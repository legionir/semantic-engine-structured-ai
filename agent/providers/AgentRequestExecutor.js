"use strict";


const { httpTransport } = require("./HttpTransport");
const compatibility = require("./RequestCompatibility");
const { hasMultiProviderConfig } = require("./RoleProfileOverrides");
const { logs: defaultLogs, clip } = require("../runtime/LogStore");
const { streamSession, readChatCompletion } = require("./ChatStream");
const ResponseUsage = require("./ResponseUsage");
const { limiter: defaultLimiter } = require("./RateLimiter");
const { createRoutedRequest } = require("./RoutedRequest");
const ResponseRetry = require("./ResponseRetry");
const { describeEndpoint, createRateLimitPolicy } = require("./RateLimitPolicy");
const { endpointRefusal } = require("./ProviderResolution");
const createResponseSchemaPolicy = require("./ResponseSchemaPolicy");
const normalizeRequestText = require("./RequestTextNormalization");


function createAgentRequestExecutor(deps) {

    const transport = deps.transport || httpTransport;
    const logs = deps.logs || defaultLogs;
    const limiter = deps.limiter || defaultLimiter;
    const rateLimitPolicy = createRateLimitPolicy(deps, limiter);
    const { schemaKeyFor, responseFormatAllowed, mentionsSchemaRejection, degradedSchemas } = createResponseSchemaPolicy(deps.settings);
    const routedRequest = createRoutedRequest(deps, {
        transport,
        logs,
        rateLimitPolicy,
        schemaRejected: mentionsSchemaRejection
    });
    async function sendAgentRequest(options) {
        const { agentDefinition, role } = options;
        const profile = deps.endpointFor(role, agentDefinition);
        if (!profile.model_chain?.length) return sendToModel(options, profile);

        // All attempts and schema negotiation share the original request deadline.
        deps.assertRunActive("model request");
        const signal = deps.createRequestSignal(options.timeoutMs);
        const chain = profile.model_chain;
        try {
            for (let index = 0; index < chain.length; index++) {
                const candidate = index === 0 ? profile : deps.endpointFor(role, agentDefinition, chain[index]);
                try {
                    const answer = await sendToModel(options, candidate, signal);
                    if (answer.routing) Object.assign(answer.routing, {
                        chain_position: index + 1,
                        fallback: index > 0
                    });
                    return answer;
                } catch (error) {
                    if (!error.chainFailure || signal.signal.aborted || deps.isRunCancelled() || index === chain.length - 1) {
                        // The legacy retry controller must not replay a finished or partial chain.
                        error.retryable = false;
                        throw error;
                    }
                    logs.record("warn", "ai", `Model routing fallback (${candidate.role}): ${chain[index]} → ${chain[index + 1]}`, {
                        role: candidate.role, model: candidate.model, provider: candidate.provider,
                        status: error.status, code: error.code, from: chain[index], to: chain[index + 1]
                    });
                }
            }
        } finally {
            signal.release();
        }
    }

    async function sendToModel(options, profile, chainSignal = null) {
        const { agentDefinition, responseFormat, role } = options;
        if (!String(profile.model || "").trim()) {
            const message =
                `No model is configured for role ${role || "MAIN"}; ` +
                `set ENDPOINT_${role || "MAIN"}_MODEL in the Layers settings.`;
            deps.logLine(options.scope, message);
            const error = new Error(message);
            error.no_model = true;
            throw error;
        }

        const endpointError = endpointRefusal(profile, role);
        if (endpointError) {
            deps.logLine(options.scope, endpointError.message);
            logs.error("ai", endpointError.message, {
                agent: role === "SUMMARY" ? "summariser" : agentDefinition?.name || "main_agent",
                role: role || "MAIN", model: profile.model, model_source: profile.model_source || undefined,
                provider: profile.provider || undefined, code: endpointError.code, retryable: false
            });
            if (chainSignal && ["unknown_provider", "provider_disabled", "missing_secret", "no_endpoint"].includes(endpointError.code)) {
                endpointError.chainFailure = true;
            }
            throw endpointError;
        }

        const key = schemaKeyFor(profile, role);

        try {
            return await performAgentRequest(options, profile, key, chainSignal);
        } catch (error) {
            if (!error.schema_rejected || (chainSignal && !error.chainFailure) || responseFormat === null || degradedSchemas.has(key)) {
                throw error;
            }

            degradedSchemas.add(key);
            deps.logLine(
                options.scope,
                `The endpoint rejected the response schema; continuing without it for ${profile.model}`
            );
            deps.events.emit("endpoint:degraded", {
                role: role || "MAIN",
                model: profile.model,
                endpoint: profile.endpoint,
                reason: error.message.slice(0, 200),
                dropped: "response_format"
            });

            return performAgentRequest(options, profile, key, chainSignal);
        }
    }

    async function performAgentRequest({
        messages,
        agentDefinition,
        tools,
        responseFormat,
        timeoutMs,
        role,
        reasoning_effort
    }, profile, schemaKey, chainSignal = null) {
        let request = deps.buildAgentRequest({
            messages,
            agentDefinition,
            tools,
            responseFormat,
            role,
            reasoningEffort: reasoning_effort,
            withSchema: responseFormatAllowed(schemaKey),
            ...(chainSignal ? { endpointProfile: profile } : {})
        });

        request = normalizeRequestText(request);
        deps.assertRunActive("model request");

        const agent = role === "SUMMARY" ? "summariser" : agentDefinition?.name || "main_agent";
        const providerKey = profile.provider || describeEndpoint(profile.endpoint).host;

        const waitingSince = Date.now();

        let requestStarted = false;
        const announceRequestStart = () => {
            if (requestStarted) return;
            requestStarted = true;
            deps.events.emit("request:start", { agent, role: role || "MAIN", model: profile.model });
        };
        const announceRateSlot = () => deps.events.emit("request:rate_clear", {
            agent, role: role || "MAIN", model: profile.model
        });

        let live;

        const finishWaiting = (outcome, usage = null) => {
            const ttfb = live?.ttfbMs?.() ?? null;
            return deps.events.emit("request:end", {
                agent,
                role: role || "MAIN",
                outcome,
                provider: providerKey,
                duration_ms: Date.now() - waitingSince,
                ttfb_ms: ttfb,
                ...ResponseUsage.endFields(usage, profile.model)
            });
        };

        const target = describeEndpoint(profile.endpoint);
        const who = `${profile.provider || target.host}, ${profile.model}${profile.model_source ? `, model_source ${profile.model_source}` : ""}`;
        const failureContext = extra => ({
            agent,
            role: role || "MAIN",
            model: profile.model,
            model_source: profile.model_source || undefined,
            provider: profile.provider || target.host,
            provider_source: profile.provider_id ? "PROVIDERS" : undefined,
            endpoint: target.endpoint,
            duration_ms: Date.now() - waitingSince,
            ...extra
        });

        if (chainSignal || hasMultiProviderConfig(deps.settings)) {
            const requestSignal = chainSignal || deps.createRequestSignal(timeoutMs);
            live = streamSession(deps, { agent, role: role || "MAIN", provider: providerKey, model: profile.model }, requestSignal, { deferWatchdog: true });
            return routedRequest.performRoutedRequest({
                request,
                profile,
                who,
                role,
                agent,
                waitingSince,
                requestSignal,
                chainCandidate: Boolean(chainSignal),
                finishWaiting,
                failureContext,
                live,
                onRequestStart: announceRequestStart,
                onRequestSlot: announceRateSlot
            });
        }

        const compatTarget = { name: profile.provider || "openai-compatible", baseUrl: profile.endpoint };
        let truncationRetried = false;

        for (let attempt = 0; ; attempt++) {

            const sent = compatibility.applyLearnedWire(compatTarget, request);
            const requestSignal = deps.createRequestSignal(timeoutMs);

            try {
                await rateLimitPolicy.respect(profile, role, agent, requestSignal.signal);
                announceRateSlot();
            } catch (caught) {
                const signalAborted = requestSignal.signal.aborted;
                requestSignal.release();

                if (caught.code !== "aborted" && !signalAborted) {
                    throw caught;
                }

                const reason = caught.message || "rate-limit wait cancelled";
                const aborted = new Error(`Model request aborted: ${reason}`);
                aborted.retryable = !deps.isRunCancelled();
                finishWaiting("aborted");
                logs.record(
                    deps.isRunCancelled() ? "info" : "warn",
                    "ai",
                    `AI request aborted while waiting for a rate-limit slot (${profile.model}): ${reason}`,
                    failureContext({ retryable: aborted.retryable })
                );
                throw aborted;
            }

            announceRequestStart();
            live = streamSession(deps, { agent, role: role || "MAIN", provider: providerKey, model: profile.model }, requestSignal);

            let response;
            let text;

            try {
                response = await transport.request({
                    url: profile.endpoint,
                    method: "POST",
                    
                    headers: {
                        "Content-Type": "application/json",
                        ...(profile.headers && Object.keys(profile.headers).length ? profile.headers : profile.api_key ? { "Authorization": `Bearer ${profile.api_key}` } : {})
                    },
                    body: JSON.stringify(live.body(sent)),
                    signal: live.signal
                });
                const read = await readChatCompletion(response, live);
                text = read.text ?? JSON.stringify(read.data);
            } catch (caught) {
                const error = live.watchdog.reason ? Object.assign(new Error(""), { name: "AbortError" }) : caught;
                if (error.name === "AbortError") {
                    const reason = live.abortReason();
                    const aborted = new Error(`Model request aborted: ${reason}`);
                    aborted.retryable = !deps.isRunCancelled();
                    aborted.repetition = live.watchdog.kind === "repetition";
                    finishWaiting("aborted");
                    logs.record(
                        deps.isRunCancelled() ? "info" : "warn",
                        "ai",
                        `AI request aborted (${who}): ${reason}`,
                        failureContext({ retryable: aborted.retryable, streamed_chars: live.deltas.chars || undefined })
                    );
                    throw aborted;
                }

                error.retryable = error.retryable !== false;
                finishWaiting("failed");
                const cause = error.cause && (error.cause.message || error.cause.code);
                logs.error(
                    "ai",
                    `AI request to ${target.host} failed (${who}): ${error.message}${cause && cause !== error.message ? ` — ${cause}` : ""}`,
                    failureContext({ code: error.code || error.cause?.code, cause, retryable: true })
                );
                throw error;
            } finally {
                live.watchdog.stop();
                requestSignal.release();
            }

            const responseOk = response.status >= 200 && response.status < 300;

            let data;
            let parsed = true;
            try {
                data = JSON.parse(text);
            } catch {
                parsed = false;
                data = text;
            }

            if (!responseOk) {
                const failure = new Error(`API Error ${response.status}: ${(parsed ? JSON.stringify(data) : data).slice(0, 300)}`);
                failure.status = response.status;
                failure.retryable = deps.isRetryableStatus(response.status);
                failure.retryAfter = response.header("retry-after");
                failure.schema_rejected = Boolean(sent.response_format) && mentionsSchemaRejection(text);
                Object.defineProperty(failure, "body", { value: parsed ? data : undefined, enumerable: false });

                if (failure.status === 429) {
                    const retrySeconds = Number(failure.retryAfter);
                    rateLimitPolicy.defer(
                        profile,
                        Number.isFinite(retrySeconds) && retrySeconds > 0 ? retrySeconds * 1000 : NaN,
                        role
                    );
                }

                if (request.tool_protocol_mode === "auto") {
                    const protocolFallback = compatibility.retryToolProtocol(compatTarget, request, failure);
                    if (protocolFallback === "envelope") {
                        logs.record("warn", "ai", "Native tool protocol was refused for " + profile.model + "; retrying with the JSON envelope", failureContext({ status: response.status, tool_protocol: "envelope", response: clip(text, 1000) }));
                        request = deps.buildAgentRequest({ messages, agentDefinition, tools, responseFormat, role, reasoningEffort: reasoning_effort, withSchema: responseFormatAllowed(schemaKey) });
                        continue;
                    }
                }

                const adjustment = compatibility.retryWire(compatTarget, sent, failure, attempt);

                if (adjustment) {
                    logs.record("warn", "ai", `The endpoint refused ${adjustment.key || adjustment.field} for ${profile.model}; sending again without it`,
                        failureContext({ status: response.status, adjustment, response: clip(text, 1000) }));
                    
                    continue;
                }

                finishWaiting(`http ${response.status}`);

                logs.error(
                    "ai",
                    `AI request failed: HTTP ${response.status} from ${target.host} (${who})`,
                    failureContext({
                        status: response.status,
                        retryable: failure.retryable,
                        retry_after: failure.retryAfter || undefined,
                        schema_rejected: failure.schema_rejected || undefined,
                        response: clip(text, 4000)
                    })
                );
                throw failure;
            }

            const retryRequest = ResponseRetry.retryTruncatedRequest({
                request,
                data,
                alreadyRetried: truncationRetried,
                settings: deps.settings,
                logs,
                failureContext,
                text,
                clip
            });
            if (retryRequest) {
                request = retryRequest;
                truncationRetried = true;
                continue;
            }

            if (!parsed) {
                finishWaiting("invalid response");
                logs.error(
                    "ai",
                    `AI response from ${target.host} is not valid JSON (${who})`,
                    failureContext({ status: response.status, response: clip(text, 4000) })
                );
                throw new Error(`Invalid JSON response: ${text}`);
            }

            if (request.tool_protocol_mode === "auto") {
                const observedProtocol = compatibility.protocolFromMessage(data?.choices?.[0]?.message);
                if (observedProtocol) compatibility.learnToolProtocol(compatTarget, request, observedProtocol);
            }

            finishWaiting("answered", ResponseUsage.record(deps, data, { profile, agent, role: role || "MAIN", request }));

            logs.record(
                "debug",
                "ai",
                `AI request answered (${profile.model}) in ${Date.now() - waitingSince} ms`,
                failureContext({ streamed_chars: live.deltas.chars || undefined })
            );

            return data;
        }
    }

    return {
        sendAgentRequest,
        performAgentRequest,
        schemaKeyFor,
        responseFormatAllowed,
        mentionsSchemaRejection,
        degradedSchemas
    };
}

module.exports = { createAgentRequestExecutor };
