"use strict";

/* Provider request transport and schema-degradation policy extracted from
   agent.js. Runtime-specific behavior is injected at construction. */

const { httpTransport } = require("./HttpTransport");
const { ProviderRouter } = require("./ProviderRouter");
const { providerNames } = require("./ProviderRegistry");
const { asProviderError } = require("./ProviderError");
const compatibility = require("./RequestCompatibility");
const { routedConfig } = require("./RoleProfileOverrides");
const { logs: defaultLogs, clip } = require("../runtime/LogStore");
const { streamSession, readChatCompletion } = require("./ChatStream");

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

    function mentionsSchemaRejection(text) {
        return /json_?schema|response_format|jsonschemavalidation|schema validation|invalid response for the expected schema/i
            .test(String(text || ""));
    }

    function hasMultiProviderConfig() {
        const provider = deps.settings.get("AGENT_PROVIDER");
        if (provider && provider !== "openai-compatible" && providerNames().includes(provider)) {
            return true;
        }
        const realStore = typeof deps.settings.definitionOf === "function";
        const roles = deps.settings.get("PROVIDER_ROLES");
        if (roles && String(roles).trim() !== "" && (realStore || String(roles).trim().startsWith("{"))) {
            return true;
        }
        const fallbacks = deps.settings.get("PROVIDER_FALLBACKS");
        if (fallbacks && String(fallbacks).trim() !== "" && (realStore || String(fallbacks).trim().startsWith("["))) {
            return true;
        }
        return false;
    }

    async function sendAgentRequest(options) {
        const { agentDefinition, responseFormat, role } = options;
        const profile = deps.endpointFor(role, agentDefinition);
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

    async function performRoutedRequest({
        request,
        profile,
        role,
        agent,
        waitingSince,
        requestSignal,
        finishWaiting,
        failureContext
    }) {
        const config = routedConfig(deps.settings, profile);
        const primaryProvider = config.primary.provider;

        const router = new ProviderRouter({ config, transport });
        const roleKey = role || "MAIN";
        let data;

        /* plan P5: the same two clocks and model:delta as the default path */
        const live = streamSession(deps, { agent, role: roleKey }, requestSignal);

        try {
            data = await router.complete(
                {
                    model: request.model,
                    messages: request.messages,
                    tools: request.tools,
                    toolChoice: request.tool_choice,
                    parallelToolCalls: request.parallel_tool_calls,
                    responseFormat: request.response_format,
                    maxTokens: request.max_tokens || request.max_completion_tokens,
                    temperature: request.temperature,
                    stream: live.streaming
                },
                { role: roleKey, signal: live.signal, onDelta: live.providerDelta }
            );
            live.deltas.flush();
        } catch (caught) {
            const err = asProviderError(caught, primaryProvider);
            if (live.watchdog.reason || err.code === "aborted" || err.name === "AbortError") {
                const aborted = new Error(`Model request aborted: ${live.abortReason() || err.message}`);
                aborted.retryable = !deps.isRunCancelled();
                aborted.repetition = live.watchdog.kind === "repetition";
                finishWaiting("aborted");
                logs.record(
                    deps.isRunCancelled() ? "info" : "warn",
                    "ai",
                    `AI request aborted (${profile.model}): ${live.abortReason()}`,
                    failureContext({ provider: err.provider || primaryProvider, retryable: aborted.retryable })
                );
                throw aborted;
            }

            finishWaiting(err.status ? `http ${err.status}` : "failed");
            const failure = new Error(
                err.status
                    ? `API Error ${err.status}: ${String(err.message || "").slice(0, 300)}`
                    : String(err.message || "Model request failed")
            );
            if (err.status) failure.status = err.status;
            failure.retryable = err.retryable === true || (err.status ? deps.isRetryableStatus(err.status) : true);
            if (Number.isFinite(err.retryAfterMs)) {
                failure.retryAfter = String(err.retryAfterMs / 1000);
            }
            failure.schema_rejected = Boolean(request.response_format) && mentionsSchemaRejection(err.message);
            logs.error(
                "ai",
                `AI request failed${err.status ? `: HTTP ${err.status}` : ""} (${err.provider || primaryProvider}, ${profile.model})`,
                failureContext({
                    provider: err.provider || primaryProvider,
                    status: err.status,
                    code: err.code,
                    retryable: failure.retryable,
                    retry_after: failure.retryAfter || undefined,
                    schema_rejected: failure.schema_rejected || undefined,
                    response: clip(err.message || "", 4000)
                })
            );
            throw failure;
        } finally {
            live.watchdog.stop();
            requestSignal.release();
        }

        finishWaiting("answered");
        if (typeof deps.recordUsage === "function" && data) {
            deps.recordUsage({ model: data.model || profile.model, usage: data.usage, agent, role: roleKey, request, response: data });
        }
        return data;
    }

    async function performAgentRequest({
        messages,
        agentDefinition,
        tools,
        responseFormat,
        timeoutMs,
        role,
        reasoning_effort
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
        const waitingSince = Date.now();
        const agent = role === "SUMMARY" ? "summariser" : agentDefinition?.name || "main_agent";

        deps.events.emit("request:start", { agent, role: role || "MAIN", model: profile.model });

        const finishWaiting = outcome => deps.events.emit("request:end", {
            agent,
            role: role || "MAIN",
            outcome,
            duration_ms: Date.now() - waitingSince
        });

        /* what every failure record says about the request */
        const target = describeEndpoint(profile.endpoint);
        const failureContext = extra => ({
            agent,
            role: role || "MAIN",
            model: profile.model,
            provider: profile.provider || target.host,
            endpoint: target.endpoint,
            duration_ms: Date.now() - waitingSince,
            ...extra
        });

        if (hasMultiProviderConfig()) {
            const requestSignal = deps.createRequestSignal(timeoutMs);
            return performRoutedRequest({
                request,
                profile,
                role,
                agent,
                waitingSince,
                requestSignal,
                finishWaiting,
                failureContext
            });
        }

        const compatTarget = { name: "openai-compatible", baseUrl: profile.endpoint };

        for (let attempt = 0; ; attempt++) {

            const sent = compatibility.applyLearnedWire(compatTarget, request);
            const requestSignal = deps.createRequestSignal(timeoutMs);
            /* plan P5: streamed, with a first-token and an idle clock (ChatStream) */
            const live = streamSession(deps, { agent, role: role || "MAIN" }, requestSignal);

            let response;
            let text;

            try {
                response = await transport.request({
                    url: profile.endpoint,
                    method: "POST",
                    /* a cleared key sends no Authorization at all, not "Bearer " */
                    headers: {
                        "Content-Type": "application/json",
                        ...(profile.api_key ? { "Authorization": `Bearer ${profile.api_key}` } : {})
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
                        `AI request aborted (${profile.model}): ${reason}`,
                        failureContext({ retryable: aborted.retryable, streamed_chars: live.deltas.chars || undefined })
                    );
                    throw aborted;
                }

                error.retryable = error.retryable !== false;
                finishWaiting("failed");
                const cause = error.cause && (error.cause.message || error.cause.code);
                logs.error(
                    "ai",
                    `AI request to ${target.host} failed (${profile.model}): ${error.message}${cause && cause !== error.message ? ` — ${cause}` : ""}`,
                    failureContext({ code: error.code || error.cause?.code, cause, retryable: true })
                );
                throw error;
            } finally {
                live.watchdog.stop();
                requestSignal.release();
            }

            const responseOk = response.status >= 200 && response.status < 300;

            if (responseOk) {
                finishWaiting("answered");
            }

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
                    `AI request failed: HTTP ${response.status} from ${target.host} (${profile.model})`,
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
                logs.error(
                    "ai",
                    `AI response from ${target.host} is not valid JSON (${profile.model})`,
                    failureContext({ status: response.status, response: clip(text, 4000) })
                );
                throw new Error(`Invalid JSON response: ${text}`);
            }

            /* P3-05: what the response cost, against the run's cap */
            if (typeof deps.recordUsage === "function" && data) {
                deps.recordUsage({ model: data.model || profile.model, usage: data.usage, agent, role: role || "MAIN", request, response: data });
            }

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
