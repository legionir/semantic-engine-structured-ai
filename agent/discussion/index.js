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
 * 2. endpointFor — a direct fetch to the resolved chat/completions
 *               endpoint, for standalone use (tests, scripts, the CLI
 *               discussion mode) where the full runtime is not loaded.
 */
function createLlmCaller({ callAI, endpointFor, reasoningEffort } = {}) {

    if (typeof callAI === "function") {

        return async (messages, personaDef) => {

            const data = await callAI({
                messages,
                agentDefinition: {
                    name: personaDef.id,
                    temperature: 0.2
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

            const profile =
                endpointFor(personaDef.model_role || "L1", null);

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

                response =
                    await fetch(profile.endpoint, {
                        method: "POST",
                        headers: {
                            "Content-Type": "application/json",
                            ...(profile.api_key ? { "Authorization": `Bearer ${profile.api_key}` } : {})
                        },
                        body: JSON.stringify(sent)
                    });

                text = await response.text();

                if (response.ok) {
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
        model_role: persona.model_role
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
