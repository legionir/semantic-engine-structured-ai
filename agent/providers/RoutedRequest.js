"use strict";

/* The multi-provider routed leg of the agent request executor: one
   request through the ProviderRouter with the same abort handling,
   429 deferral, schema-rejection marking and usage accounting as the
   single-endpoint path. Runtime-specific behavior is injected. */

const { ProviderRouter } = require("./ProviderRouter");
const { asProviderError } = require("./ProviderError");
const { routedConfig, chainCandidateConfig } = require("./RoleProfileOverrides");
const { streamSession } = require("./ChatStream");
const ResponseUsage = require("./ResponseUsage");
const { clip } = require("../runtime/LogStore");
const compatibility = require("./RequestCompatibility");

function createRoutedRequest(deps, helpers) {

    const { transport, logs, rateLimitPolicy, schemaRejected } = helpers;

    async function performRoutedRequest({
        request,
        profile,
        role,
        agent,
        waitingSince,
        requestSignal,
        chainCandidate = false,
        finishWaiting,
        failureContext,
        live: shared = null,
        who = null,
        onRequestStart = () => {},
        onRequestSlot = () => {}
    }) {
        const roleKey = role || "MAIN";
        const standardConfig = chainCandidate ? null : routedConfig(deps.settings, profile);
        let primaryProvider = standardConfig ? standardConfig.primary.provider : profile.provider;
        let started = false;
        let streamed = false;
        let data;

        const live = shared || streamSession(deps, { agent, role: roleKey }, requestSignal);

        try {
            const config = standardConfig || chainCandidateConfig(deps.settings, profile);
            primaryProvider = config.primary.provider;
            const router = new ProviderRouter({ config, transport });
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
                {
                    role: roleKey,
                    signal: live.signal,
                    beforeAttempt: async spec => {
                        await rateLimitPolicy.respect(
                            chainCandidate ? profile : { ...profile, endpoint: spec.baseUrl },
                            roleKey,
                            agent,
                            live.signal
                        );
                        onRequestSlot();
                        live.watchdog.useIdle(spec.idleTimeoutMs);
                        live.start();
                        onRequestStart();
                        started = true;
                    },
                    onRateLimit: (spec, retryAfterMs) => rateLimitPolicy.defer(
                        chainCandidate ? profile : { ...profile, endpoint: spec.baseUrl },
                        retryAfterMs,
                        roleKey
                    ),
                    onDelta: chainCandidate && live.providerDelta ? delta => {
                        streamed = true;
                        live.providerDelta(delta);
                    } : live.providerDelta,
                    /* the watchdog + run deadline own the clock: no second,
                       raw timeout inside the provider may cut a healthy
                       stream that is still delivering chunks */
                    timeoutMs: Infinity
                }
            );
            if (live.watchdog.signal.aborted) throw live.watchdog.signal.reason;
            if (request.tool_protocol_mode === "auto") {
                const observedProtocol = compatibility.protocolFromMessage(data?.choices?.[0]?.message);
                if (observedProtocol) compatibility.learnToolProtocol({ name: profile.provider || "openai-compatible", baseUrl: profile.endpoint }, request, observedProtocol);
            }
            live.deltas.flush();
        } catch (caught) {
            const err = asProviderError(caught, primaryProvider);
            if (live.watchdog.reason || err.code === "aborted" || err.name === "AbortError") {
                const aborted = new Error(`Model request aborted: ${live.abortReason() || err.message}`);
                aborted.retryable = !deps.isRunCancelled();
                aborted.repetition = live.watchdog.kind === "repetition";
                if (chainCandidate && started && live.watchdog.reason && !streamed && !requestSignal.signal.aborted && !aborted.repetition) {
                    aborted.chainFailure = true;
                    aborted.code = "first_token_timeout";
                }
                finishWaiting("aborted");
                logs.record(
                    deps.isRunCancelled() ? "info" : "warn",
                    "ai",
                    `AI request aborted (${who || profile.model}): ${live.abortReason()}`,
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
            if (chainCandidate) {
                failure.code = err.code;
                failure.chainFailure = started && !streamed && !requestSignal.signal.aborted &&
                    Array.isArray(err.attempts) && err.attempts.some(attempt => !attempt.ok);
            }
            failure.retryable = err.retryable === true || (err.status ? deps.isRetryableStatus(err.status) : true);
            if (Number.isFinite(err.retryAfterMs)) {
                failure.retryAfter = String(err.retryAfterMs / 1000);
            }
            failure.schema_rejected = Boolean(request.response_format) && schemaRejected(err.message);
            logs.error(
                "ai",
                `AI request failed${err.status ? `: HTTP ${err.status}` : ""} (${who || `${err.provider || primaryProvider}, ${profile.model}`})`,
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
            if (!chainCandidate) requestSignal.release();
        }

        if (chainCandidate && data.routing) data.routing.provider_id = profile.provider_id;
        /* P3-05: what the response cost, against the run's cap; request:end carries its tokens */
        finishWaiting("answered", ResponseUsage.record(deps, data, { profile, agent, role: roleKey, request }));
        /* RT-21: the routed leg leaves the same debug record as the direct one */
        logs.record(
            "debug",
            "ai",
            `AI request answered (${profile.model}) in ${Date.now() - waitingSince} ms`,
            failureContext({ streamed_chars: live.deltas.chars || undefined })
        );
        return data;
    }

    return { performRoutedRequest };
}

module.exports = { createRoutedRequest };
