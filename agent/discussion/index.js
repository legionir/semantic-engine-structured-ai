"use strict";

const { PERSONAS, OBSERVER } = require("./personas");
const { DiscussionEngine } = require("./engine");
const { TranscriptStore } = require("./transcript");
const { TranscriptRepository, transcriptRepository } = require("./TranscriptRepository");
const { DiscussionService } = require("./DiscussionService");
const DiscussionContext = require("./DiscussionContext");
const { PersonaRunner } = require("./personaRunner");
const { ObserverRunner } = require("./observerRunner");
const { LoopDetector } = require("./loopDetector");
const compatibility = require("../providers/RequestCompatibility");
const settings = require("../config");
const { httpTransport } = require("../providers/HttpTransport");
const { StreamWatchdog, readChatCompletion } = require("../providers/ChatStream");

/**
 * Factory for an LLM caller that speaks the discussion protocol:
 *
 *   async (messages, personaDef) => { content: string }
 *
 * Two backends, in order of preference:
 *
 * 1. callAI   — the agent runtime's request path (agent.js). Preferred
 *               because it carries the role-based endpoint resolution
 *               (ENDPOINT_L1/L2/...), retries and the run budget.
 *
 * 2. endpointFor — a direct request to the resolved chat/completions
 *               endpoint, for standalone use (tests, scripts, the CLI
 *               discussion mode) where the full runtime is not loaded.
 *               It goes through the shared transport (AGENT_PROXY_URL)
 *               and the first-token/idle clocks of plan P5.
 */
function createLlmCaller({ callAI, endpointFor, reasoningEffort } = {}) {

    if (typeof callAI === "function") {

        return async (messages, personaDef) => {

            const data = await callAI({
                messages,
                agentDefinition: {
                    name: personaDef.id,
                    temperature: 0.2,
                    /* item 33: a persona's own model rides along to endpointFor */
                    ...(personaDef.model ? { model: personaDef.model } : {})
                },
                tools: undefined,
                responseFormat: null,
                role: personaDef.model_role || "L1",
                scope: personaDef.id,
                ...(reasoningEffort ? { reasoning_effort: reasoningEffort } : {})
            });

            const content =
                data?.choices?.[0]?.message?.content || "";

            return {
                content:
                    typeof content === "string"
                        ? content
                        : JSON.stringify(content)
            };
        };
    }

    if (typeof endpointFor === "function") {

        return async (messages, personaDef) => {

            /* item 33: a persona with its own model runs on that model
               (its role layer still picks the endpoint and defaults) */
            const profile =
                endpointFor(
                    personaDef.model_role || "L1",
                    personaDef.model ? { model: personaDef.model } : null
                );

            /* the same provider resolution as every runtime path: a
               role without an explicit provider/endpoint is refused here,
               never posted to a bare "/chat/completions" */
            if (!String(profile.model || "").trim()) {
                throw Object.assign(new Error(`No model is configured for role ${profile.role || personaDef.model_role || "L1"}`), { code: "no_model" });
            }
            if (profile.endpoint_error || !profile.endpoint) {
                throw Object.assign(
                    new Error(profile.endpoint_error?.message || `No endpoint for role ${profile.role || "L1"} (provider ${profile.provider || "none"})`),
                    { code: profile.endpoint_error?.code || "no_endpoint" }
                );
            }
            if (profile.provider_type && !["openai-compatible", "openai", "openrouter"].includes(profile.provider_type)) {
                throw Object.assign(
                    new Error(`the standalone discussion caller speaks the OpenAI chat API; provider ${profile.provider} is ${profile.provider_type} — run the discussion inside the agent runtime`),
                    { code: "unsupported_provider" }
                );
            }

            const target = { name: "openai-compatible", baseUrl: profile.endpoint };

            const request = {
                model: profile.model,
                messages,
                temperature: 0.2,
                ...((reasoningEffort || profile.reasoning_effort)
                    ? { reasoning_effort: reasoningEffort || profile.reasoning_effort }
                    : {})
            };

            let response;
            let text;

            /* an optional parameter the model refuses is dropped and remembered
               (providers/RequestCompatibility), as on the runtime's path */
            for (let attempt = 0; ; attempt++) {

                const sent = compatibility.applyLearnedWire(target, request);

                const watchdog = new StreamWatchdog({
                    firstTokenMs: settings.get("MODEL_FIRST_TOKEN_TIMEOUT_MS"),
                    idleMs: settings.get("MODEL_IDLE_TIMEOUT_MS")
                });

                try {
                    response =
                        await httpTransport.request({
                            method: "POST",
                            url: profile.endpoint,
                            headers: {
                                "Content-Type": "application/json",
                                ...(profile.headers && Object.keys(profile.headers).length
                                    ? profile.headers
                                    : profile.api_key ? { "Authorization": `Bearer ${profile.api_key}` } : {})
                            },
                            body: JSON.stringify(settings.get("MODEL_STREAM") === true ? { ...sent, stream: true } : sent),
                            signal: watchdog.signal,
                            timeoutMs: settings.get("MAX_REQUEST_MS") || 0
                        });

                    const read = await readChatCompletion(response, { watchdog });
                    text = read.text ?? JSON.stringify(read.data);
                } catch (error) {
                    throw watchdog.reason ? new Error(`Model request aborted: ${watchdog.reason}`) : error;
                } finally {
                    watchdog.stop();
                }

                if (response.status >= 200 && response.status < 300) {
                    break;
                }

                let body;
                try { body = JSON.parse(text); } catch { body = undefined; }

                const failure = { status: response.status, message: text.slice(0, 2000), body };
                const view = compatibility.wireView(sent);
                const adjustment = attempt < 6 ? compatibility.adjustmentFor(failure, view) : null;

                if (!adjustment || !compatibility.learn(target, view, adjustment)) {
                    throw new Error(
                        `Model request failed (${response.status}): ${text.slice(0, 300)}`
                    );
                }
            }

            const data = JSON.parse(text);

            const content =
                data?.choices?.[0]?.message?.content || "";

            return {
                content:
                    typeof content === "string"
                        ? content
                        : JSON.stringify(content)
            };
        };
    }

    throw new Error(
        "createLlmCaller needs a callAI function (agent runtime) or an endpointFor function (standalone)"
    );
}

/**
 * The 15 selectable specialist personas, in registry order.
 */
function listPersonas() {

    return PERSONAS.map(persona => ({
        id: persona.id,
        name: persona.name,
        description: persona.description,
        model_role: persona.model_role,
        ...(persona.model ? { model: persona.model } : {})
    }));
}

module.exports = {
    PERSONAS,
    OBSERVER,
    DiscussionEngine,
    TranscriptStore,
    TranscriptRepository,
    transcriptRepository,
    DiscussionService,
    DiscussionContext,
    PersonaRunner,
    ObserverRunner,
    LoopDetector,
    createLlmCaller,
    listPersonas
};
