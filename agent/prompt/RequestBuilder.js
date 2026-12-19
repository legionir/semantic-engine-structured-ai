/*
|--------------------------------------------------------------------------
| Request Builder
|--------------------------------------------------------------------------
|
| The OpenAI-compatible request body, moved out of agent.js
| (EXECUTION_PLAN Phase 5, گام ۴): model, messages, temperature, tool
| declarations, parallel_tool_calls, response_format — and the plain
| completion variant (responseFormat null) the summariser gets, with no
| tool schema and no parallel flag.
|
| The body is the historical buildAgentRequest() verbatim; the endpoint
| profile and the response schema come in as injected closures so the
| module still sees live settings and registry.
|--------------------------------------------------------------------------
*/

const settings = require("../config");
const { selectToolLoad } = require("./ToolLoad");
const { wireMessage } = require("./RuntimeRole");
const compatibility = require("../providers/RequestCompatibility");

const FINAL_ANSWER_TOOL = Object.freeze({
    type: "function",
    function: {
        name: "final_answer",
        description: "Finish the task and return the final response to the user.",
        parameters: {
            type: "object",
            additionalProperties: false,
            properties: { type: { type: "string", enum: ["text", "code", "json", "markdown"] }, content: { type: "string", minLength: 1 } },
            required: ["type", "content"]
        }
    }
});
const LiteProfile = require("./LiteProfile");


class RequestBuilder {

    constructor({ endpointFor, RESPONSE_FORMAT_OF }) {

        this.endpointFor = endpointFor;

        this.RESPONSE_FORMAT_OF = RESPONSE_FORMAT_OF;

    }


    build({
        messages,
        agentDefinition,
        tools,
        responseFormat,
        role,
        reasoningEffort,
        withSchema = true,
        endpointProfile = null
    }) {

        const profile =
            endpointProfile || this.endpointFor(role, agentDefinition);

        if (responseFormat === null) {

            /*
            | A plain completion, used by the summariser.
            */

            const request = {
                model:
                    profile.model,

                messages,

                temperature:
                    agentDefinition &&
                    agentDefinition.temperature !== undefined
                        ? agentDefinition.temperature
                        : profile.temperature
            };

            const ceiling =
                settings.get("MAX_RESPONSE_TOKENS");

            const agentLimit = Number(agentDefinition?.max_tokens) || 0;

            if (ceiling > 0 && agentLimit > 0) {
                request.max_tokens = Math.min(ceiling, agentLimit);
            } else if (ceiling > 0) {
                request.max_tokens = ceiling;
            } else if (agentLimit > 0) {
                request.max_tokens = agentLimit;
            }

            const effort = reasoningEffort || profile.reasoning_effort;
            if (["low", "medium", "high", "xhigh"].includes(effort)) {
                request.reasoning_effort = effort;
            }

            return request;
        }

        /* RT-11/R6: lean mode keeps the groups a file task never needs out
           of the declarations; a deferred tool stays executable, and one the
           conversation already called is always declared. */
        const load =
            selectToolLoad(tools, {
                mode: settings.get("TOOL_DECLARATIONS"),
                history: messages
            });

        const protocolMode = settings.get("TOOL_PROTOCOL") || "auto";
        const compatibilityTarget = { name: profile.provider || "openai-compatible", baseUrl: profile.endpoint };
        const protocol = protocolMode === "auto"
            ? compatibility.toolProtocol(compatibilityTarget, { model: profile.model }) || "native"
            : protocolMode;

        const request = {
            model:
                profile.model,

            /* RT-12: runtime envelopes (run_status, runtime_notice,
               sub_agent_results) leave as system messages */
            messages:
                messages.map(wireMessage),

            temperature:
                profile.temperature,

            tools:
                protocol === "native" ? [...load.declarations, FINAL_ANSWER_TOOL] : load.declarations,

            parallel_tool_calls:
                protocol === "native" ? false : true
        };

        Object.defineProperties(request, {
            tool_protocol: { value: protocol, enumerable: false },
            tool_protocol_mode: { value: protocolMode, enumerable: false }
        });

        /* RT-3/R26: an endpoint that mixes up the native tools channel and
           the JSON action envelope can be pinned to one channel. The
           envelope stays the taught contract, and the parser still accepts
           a native tool call if the model emits one anyway. */
        const lite = LiteProfile.isLite(role);

        if (protocol === "envelope" && !lite) {
            delete request.tools;
            delete request.parallel_tool_calls;
        }

        if (load.deferred.length > 0) {
            /* visible to debugging without reaching the wire (non-enumerable:
               JSON.stringify skips it when the body is written) */
            Object.defineProperty(request, "tool_load_deferred", {
                value: load.deferred,
                enumerable: false,
                writable: true
            });
        }

        /*
        | The schema is sent unless this endpoint has already refused
        | it. Without it the model still has the contract in its
        | instructions, and the parser accepts a native tool call either
        | way.
        */

        if (withSchema && protocol !== "native") {

            request.response_format =
                this.RESPONSE_FORMAT_OF();
        }

        /*
        | Left out by default, because a gateway that caps the answer
        | for us is easier to see than a ceiling we set silently. When
        | an answer is being cut off mid-write, this is the knob that
        | fixes it.
        */

        const ceiling =
            settings.get("MAX_RESPONSE_TOKENS");

        if (ceiling > 0) {
            request.max_tokens = ceiling;
        }

        const effort = reasoningEffort || profile.reasoning_effort;
        if (["low", "medium", "high", "xhigh"].includes(effort)) {
            request.reasoning_effort = effort;
        }

        return request;
    }

}


module.exports = RequestBuilder;
