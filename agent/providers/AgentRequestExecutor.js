"use strict";

/* Provider request transport and schema-degradation policy extracted from
   agent.js. Runtime-specific behavior is injected at construction. */

const { httpTransport } = require("./HttpTransport");
const compatibility = require("./RequestCompatibility");
const { hasMultiProviderConfig } = require("./RoleProfileOverrides");
const { logs: defaultLogs, clip } = require("../runtime/LogStore");
const { streamSession, readChatCompletion } = require("./ChatStream");
const ResponseUsage = require("./ResponseUsage");
const { limiter: defaultLimiter } = require("./RateLimiter");
const { createRoutedRequest } = require("./RoutedRequest");

/* Where a request went, without credentials or query parameters. */
function describeEndpoint(url) {
    try {
        const parsed = new URL(String(url));
        return { endpoint: `${parsed.origin}${parsed.pathname}`, host: parsed.host };
    } catch {
        return { endpoint: "(invalid endpoint URL)", host: "unknown host" };
    }
}

function createAgentRequestExecutor(deps) {

    const transport = deps.transport || httpTransport;
    const logs = deps.logs || defaultLogs;
    const limiter = deps.limiter || defaultLimiter;
    const degradedSchemas = new Set();

    function schemaKeyFor(profile, role) {
        return `${role || "MAIN"}|${profile.endpoint}|${profile.model}`;
    }

    function responseFormatAllowed(key) {
        const mode = deps.settings.get("RESPONSE_FORMAT_MODE");
        if (mode === "never") return false;
        if (mode === "always") return true;
        return !degradedSchemas.has(key);
    }

    const routedRequest = createRoutedRequest(deps, {
        transport,
        logs,
        deferAfter429,
        schemaRejected: mentionsSchemaRejection
    });

    /* RT-21: the client's own RPM gate, one sliding window per endpoint */
    function rpmFor(role) {
        const roleRpm = deps.settings.get(`ENDPOINT_${(role || "MAIN").toUpperCase()}_RPM`);
        return Number(roleRpm) > 0 ? Number(roleRpm) : Number(deps.settings.get("PROVIDER_RPM")) || 0;
    }

    /* RT-21: one window per resolved provider endpoint — the provider
       name plus its real URL, never a shared "(invalid endpoint URL)" */
    function limiterKey(profile) {
        return `${profile.provider || "unknown"}|${describeEndpoint(profile.endpoint).endpoint}`;
    }

    function runSignal() {
        try {
            return typeof deps.runSignal === "function" ? deps.runSignal() || undefined : undefined;
        } catch {
            return undefined;
        }
    }

    async function respectRateLimit(profile, role, scope) {
        const rpm = rpmFor(role);
        if (rpm <= 0) return;
        try {
            await limiter.acquire(limiterKey(profile), rpm, { signal: runSignal() });
        } catch (error) {
            if (error && error.name === "AbortError") {
                const aborted = new Error(`Model request aborted: run cancelled while waiting for a rate-limit slot (${profile.provider || "unknown provider"})`);
                aborted.retryable = false;
                aborted.code = "aborted";
                deps.logLine(scope, aborted.message);
                throw aborted;
            }
            throw error;
        }
    }

    function deferAfter429(profile, retryAfterMs) {
        limiter.defer(
            limiterKey(profile),
            Number.isFinite(retryAfterMs) && retryAfterMs > 0 ? retryAfterMs : 15000
        );
    }

    function mentionsSchemaRejection(text) {
        return /json_?schema|response_format|jsonschemavalidation|schema validation|invalid response for the expected schema/i
            .test(String(text || ""));
    }

    /* the refusal for a profile without a usable endpoint, or null */
    function missingEndpoint(profile, role) {
        const roleName = role || "MAIN";
        let code = null;
        let message = null;

        if (profile.endpoint_error) {
            code = profile.endpoint_error.code || "no_endpoint";
            message = profile.endpoint_error.message;
        } else if (!profile.endpoint || describeEndpoint(profile.endpoint).endpoint === "(invalid endpoint URL)") {
            code = "no_endpoint";
            message = `No endpoint for role ${roleName} (provider ${profile.provider || "none"}, model ${profile.model}): ` +
                "pick the model from a provider in the LLM settings or set AGENT_BASE_URL.";
        }

        if (!code) return null;

        const error = new Error(message);
        error.code = code;
        error.no_endpoint = code === "no_endpoint";
        error.retryable = false;
        error.role = roleName;
        error.provider = profile.provider || null;
        return error;
    }

    async function sendAgentRequest(options) {
        const { agentDefinition, responseFormat, role } = options;
        const profile = deps.endpointFor(role, agentDefinition);

        /* there is no default model: a role with nothing configured must
           stop here, loudly, instead of sending to a dead endpoint */
        if (!String(profile.model || "").trim()) {
            const message =
                `No model is configured for role ${role || "MAIN"}; ` +
                `set ENDPOINT_${role || "MAIN"}_MODEL in the Layers settings.`;
            deps.logLine(options.scope, message);
            const error = new Error(message);
            error.no_model = true;
            error.code = "no_model";
            error.retryable = false;
            throw error;
        }

        /* item 5: no explicit provider/endpoint resolved for the role —
           refuse here, naming the role and the provider, instead of a
           POST to a bare "/chat/completions" */
        const endpointError = missingEndpoint(profile, role);
        if (endpointError) {
            deps.logLine(options.scope, endpointError.message);
            logs.error("ai", endpointError.message, {
                agent: role === "SUMMARY" ? "summariser" : agentDefinition?.name || "main_agent",
                role: role || "MAIN",
                model: profile.model,
                model_source: profile.model_source || undefined,
                provider: profile.provider || undefined,
                code: endpointError.code,
                retryable: false
            });
            throw endpointError;
        }

        const key = schemaKeyFor(profile, role);

        try {
            return await performAgentRequest(options, profile, key);
        } catch (error) {
            if (!error.schema_rejected || responseFormat === null || degradedSchemas.has(key)) {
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

            return performAgentRequest(options, profile, key);
        }
    }

    async function performAgentRequest({
        messages,
        agentDefinition,
        tools,
        responseFormat,
        timeoutMs,
        role,
        reasoning_effort,
        scope
    }, profile, schemaKey) {
        const request = deps.buildAgentRequest({
            messages,
            agentDefinition,
            tools,
            responseFormat,
            role,
            reasoningEffort: reasoning_effort,
            withSchema: responseFormatAllowed(schemaKey)
        });

        deps.assertRunActive("model request");

        /* RT-21: wait for a free slot before the request is announced */
        await respectRateLimit(profile, role, scope);

        const waitingSince = Date.now();
        const agent = role === "SUMMARY" ? "summariser" : agentDefinition?.name || "main_agent";

        deps.events.emit("request:start", { agent, role: role || "MAIN", model: profile.model });

        let live;

        const finishWaiting = (outcome, usage = null) => deps.events.emit("request:end", {
            agent,
            role: role || "MAIN",
            outcome,
            duration_ms: Date.now() - waitingSince,
            ttfb_ms: live?.ttfbMs?.() ?? null,
            ...ResponseUsage.endFields(usage, profile.model)
        });

        /* what every failure record says about the request */
        const target = describeEndpoint(profile.endpoint);
        /* item 11: the message itself names provider, model and its source */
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

        if (hasMultiProviderConfig(deps.settings)) {
            const requestSignal = deps.createRequestSignal(timeoutMs);
            live = streamSession(deps, { agent, role: role || "MAIN" }, requestSignal);
            return routedRequest.performRoutedRequest({
                request,
                profile,
                who,
                role,
                agent,
                waitingSince,
                requestSignal,
                finishWaiting,
                failureContext,
                live
            });
        }

        const compatTarget = { name: "openai-compatible", baseUrl: profile.endpoint };

        for (let attempt = 0; ; attempt++) {

            const sent = compatibility.applyLearnedWire(compatTarget, request);
            const requestSignal = deps.createRequestSignal(timeoutMs);
            live = streamSession(deps, { agent, role: role || "MAIN" }, requestSignal);

            let response;
            let text;

            try {
                response = await transport.request({
                    url: profile.endpoint,
                    method: "POST",
                    /* a cleared key sends no Authorization at all, not "Bearer " */
                    headers: {
                        "Content-Type": "application/json",
                        ...(profile.headers && Object.keys(profile.headers).length
                            ? profile.headers
                            : profile.api_key ? { "Authorization": `Bearer ${profile.api_key}` } : {})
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
                    deferAfter429(
                        profile,
                        Number.isFinite(retrySeconds) && retrySeconds > 0 ? retrySeconds * 1000 : NaN
                    );
                }

                /* an optional parameter the model refuses: sent again without it (RequestCompatibility) */
                const adjustment = compatibility.retryWire(compatTarget, sent, failure, attempt);

                if (adjustment) {
                    logs.record("warn", "ai", `The endpoint refused ${adjustment.key || adjustment.field} for ${profile.model}; sending again without it`,
                        failureContext({ status: response.status, adjustment, response: clip(text, 1000) }));
                    /* one request on screen: the wait goes on until the repeat answers */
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

            if (!parsed) {
                finishWaiting("invalid response");
                logs.error(
                    "ai",
                    `AI response from ${target.host} is not valid JSON (${who})`,
                    failureContext({ status: response.status, response: clip(text, 4000) })
                );
                throw new Error(`Invalid JSON response: ${text}`);
            }

            /* P3-05: what the response cost, against the run's cap; request:end carries its tokens */
            finishWaiting("answered", ResponseUsage.record(deps, data, { profile, agent, role: role || "MAIN", request }));

            /* R31: LOG_LEVEL=debug keeps one record per answered model
               request, so the debug log can be read on its own */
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
        missingEndpoint,
        performAgentRequest,
        schemaKeyFor,
        responseFormatAllowed,
        mentionsSchemaRejection,
        degradedSchemas
    };
}


module.exports = { createAgentRequestExecutor };
