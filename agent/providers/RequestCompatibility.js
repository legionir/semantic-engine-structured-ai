"use strict";

/*
|--------------------------------------------------------------------------
| Request compatibility
|--------------------------------------------------------------------------
|
| Two kinds of provider refusals that have nothing to do with the task:
|
| 1. Fields the runtime keeps on its own messages. The history carries
|    bookkeeping (turn_id, for one); a strict server (FastAPI/pydantic,
|    some gateways) answers 422 "Extra inputs are not permitted" for any
|    key it does not know. wireMessages() sends only what the chat format
|    defines: role, content, name, tool_calls, tool_call_id.
|
| 2. Optional parameters a model does not take: "temperature is disabled
|    for this model", "Unsupported parameter: 'max_tokens' … use
|    'max_completion_tokens'", "Unrecognized request argument supplied:
|    parallel_tool_calls", a 422 on body.temperature. adjustmentFor() reads
|    such a refusal; the provider then repeats the request without that
|    parameter (or with the renamed one) and remembers it for this
|    provider, base URL and model, so the next request does not fail first.
|
| Only optional parameters are ever dropped: model, messages and tools
| are the request itself, and a refusal of those is a real error.
|--------------------------------------------------------------------------
*/

const ROLES_WITH_NAME = new Set(["system", "developer", "user", "assistant"]);

/* the request fields a refusal may name, by the names APIs use for them */
const PARAMETERS = [
    { key: "temperature", names: ["temperature"] },
    { key: "maxTokens", names: ["max_tokens", "max_output_tokens", "maxoutputtokens", "num_predict", "max_completion_tokens"] },
    { key: "parallelToolCalls", names: ["parallel_tool_calls"] },
    { key: "toolChoice", names: ["tool_choice"] },
    { key: "responseFormat", names: ["response_format", "response_mime_type", "response_schema", "responsemimetype", "responseschema"] },
    { key: "streamUsage", names: ["stream_options"] },
    { key: "reasoningEffort", names: ["reasoning_effort"] }
];

/* the same parameters by their names in an OpenAI chat request */
const WIRE_NAMES = {
    temperature: ["temperature"],
    maxTokens: ["max_tokens", "max_completion_tokens"],
    parallelToolCalls: ["parallel_tool_calls"],
    toolChoice: ["tool_choice"],
    responseFormat: ["response_format"],
    streamUsage: ["stream_options"],
    reasoningEffort: ["reasoning_effort"]
};

const REFUSAL =
    /unsupported|not supported|isn't supported|does not support|doesn't support|disabled|not allowed|not permitted|extra inputs|extra_forbidden|unrecogni[sz]ed|unknown (parameter|field|argument|name)|invalid (parameter|field|argument)|deprecated|only the default|cannot be (used|set|specified)|is not available|no longer/;

/* what was learned, per "provider|baseUrl|model" */
const learned = new Map();


/* the message fields the chat format defines; the runtime's own keys stay home */
function wireMessage(message, dropFields) {

    if (!message || typeof message !== "object") {
        return message;
    }

    const out = { role: message.role, content: message.content === undefined ? null : message.content };

    /* RT-12: the runtime flag rides along non-enumerable, never on the wire */
    if (message.runtime === true) {
        Object.defineProperty(out, "runtime", { value: true, enumerable: false, configurable: true, writable: true });
    }

    if (typeof message.name === "string" && message.name !== "" && ROLES_WITH_NAME.has(message.role) && !dropFields.has("name")) {
        out.name = message.name;
    }

    if (message.role === "assistant" && Array.isArray(message.tool_calls) && message.tool_calls.length > 0) {
        out.tool_calls = message.tool_calls;
    }

    if (message.role === "tool" && message.tool_call_id !== undefined && message.tool_call_id !== null) {
        out.tool_call_id = message.tool_call_id;
    }

    return out;
}


function wireMessages(messages, dropFields = new Set()) {

    return Array.isArray(messages)
        ? messages.map(message => wireMessage(message, dropFields))
        : messages;
}


function keyOf(provider, request) {

    return `${provider.name}|${provider.baseUrl || ""}|${(request && request.model) || provider.model || ""}`;
}


function entryFor(key) {

    let entry = learned.get(key);

    if (!entry) {
        entry = { drop: new Set(), maxTokensField: null, dropMessageFields: new Set(), toolProtocol: null };
        learned.set(key, entry);
    }

    return entry;
}


/* the prepared request with what this model is known to refuse taken out */
function applyLearned(provider, request) {

    const entry = learned.get(keyOf(provider, request));
    const dropFields = entry ? entry.dropMessageFields : new Set();
    const out = { ...request, messages: wireMessages(request.messages, dropFields) };

    if (!entry) {
        return out;
    }

    for (const key of entry.drop) {
        if (key === "maxTokens") out.maxTokens = 0;
        else if (key === "streamUsage") out.streamUsage = false;
        else out[key] = undefined;
    }

    if (entry.maxTokensField) {
        out.maxTokensField = entry.maxTokensField;
    }

    return out;
}


/*
| The direct OpenAI-compatible path (AgentRequestExecutor) sends the chat
| request as built, so it is read and adjusted by its wire names.
*/
function wireView(request) {

    return {
        model: request.model,
        temperature: request.temperature,
        maxTokens: Number(request.max_tokens || request.max_completion_tokens || 0),
        maxTokensField: request.max_completion_tokens !== undefined ? "max_completion_tokens" : undefined,
        parallelToolCalls: request.parallel_tool_calls,
        toolChoice: request.tool_choice,
        responseFormat: request.response_format,
        reasoningEffort: request.reasoning_effort,
        stream: request.stream === true
    };
}


function applyLearnedWire(provider, request) {

    const entry = learned.get(keyOf(provider, request));
    const out = { ...request, messages: wireMessages(request.messages, entry ? entry.dropMessageFields : new Set()) };

    if (!entry) {
        return out;
    }

    for (const key of entry.drop) {
        for (const name of WIRE_NAMES[key] || []) delete out[name];
    }

    if (entry.maxTokensField === "max_completion_tokens" && out.max_tokens !== undefined) {
        out.max_completion_tokens = out.max_tokens;
        delete out.max_tokens;
    }

    return out;
}


/*
| For a wire request that failed: the adjustment that was learned (send
| again), or null. The response schema keeps the executor's own policy.
*/
function retryWire(provider, sent, failure, attempt) {

    const view = wireView(sent);
    const adjustment = attempt < 6 ? adjustmentFor(failure, view) : null;

    return adjustment && adjustment.key !== "responseFormat" && learn(provider, view, adjustment) ? adjustment : null;
}


function parameterNamed(name) {

    const wanted = String(name || "").toLowerCase().replace(/^body\./, "");

    return PARAMETERS.find(parameter => parameter.names.includes(wanted)) || null;
}


function textOf(error) {

    let body = "";

    try {
        body = error && error.body !== undefined ? JSON.stringify(error.body) : "";
    } catch {
        body = "";
    }

    return `${(error && error.message) || ""} ${body}`.toLowerCase();
}


/* pydantic/FastAPI: {"detail":[{"type":"extra_forbidden","loc":["body","messages",8,"user","turn_id"]}]} */
function fromValidationDetail(body) {

    const details = body && Array.isArray(body.detail) ? body.detail : [];

    for (const item of details) {

        const loc = Array.isArray(item && item.loc) ? item.loc.map(String) : [];
        const kind = String((item && item.type) || "");
        const message = String((item && item.msg) || "").toLowerCase();

        if (loc[0] !== "body" || !(kind === "extra_forbidden" || REFUSAL.test(message))) {
            continue;
        }

        if (loc[1] === "messages" && loc.length > 2) {
            return { kind: "message_field", field: loc[loc.length - 1] };
        }

        const parameter = parameterNamed(loc[1]);

        if (parameter && loc.length === 2) {
            return { kind: "drop", key: parameter.key };
        }
    }

    return null;
}


/*
| What to change so the request goes through, or null when the refusal
| is not about an optional parameter. `request` is what was sent: a
| parameter it did not carry cannot be the culprit.
*/
function adjustmentFor(error, request = {}) {

    if (!error || ![400, 404, 422].includes(Number(error.status))) {
        return null;
    }

    const validation = fromValidationDetail(error.body);

    if (validation) {
        return validation;
    }

    const text = textOf(error);

    /* "Unsupported parameter: 'max_tokens' … Use 'max_completion_tokens' instead." */
    if (/max_tokens/.test(text) && /max_completion_tokens/.test(text) && request.maxTokens > 0 && request.maxTokensField !== "max_completion_tokens") {
        return { kind: "rename_max_tokens", field: "max_completion_tokens" };
    }

    const named =
        error.body && error.body.error && typeof error.body.error === "object"
            ? parameterNamed(error.body.error.param)
            : null;

    const candidates = named ? [named] : PARAMETERS;

    for (const parameter of candidates) {

        const sent =
            parameter.key === "maxTokens" ? request.maxTokens > 0
                : parameter.key === "streamUsage" ? request.stream === true
                    : request[parameter.key] !== undefined && request[parameter.key] !== null;

        if (!sent) {
            continue;
        }

        const mentioned = parameter.names.some(name => text.includes(name));

        if (!mentioned && !named) {
            continue;
        }

        if (REFUSAL.test(text)) {
            return { kind: "drop", key: parameter.key };
        }

        /* a ceiling above what the model allows: its own default is the safe answer */
        if (parameter.key === "maxTokens" && /too large|must be (less|at most|<=)|exceeds|at most|maximum/.test(text)) {
            return { kind: "drop", key: "maxTokens" };
        }
    }

    return null;
}


/* records the adjustment; false when it was already in force (nothing new to try) */
function learn(provider, request, adjustment) {

    const entry = entryFor(keyOf(provider, request));

    if (adjustment.kind === "drop") {
        if (entry.drop.has(adjustment.key)) return false;
        entry.drop.add(adjustment.key);
        return true;
    }

    if (adjustment.kind === "rename_max_tokens") {
        if (entry.maxTokensField === adjustment.field) return false;
        entry.maxTokensField = adjustment.field;
        return true;
    }

    if (adjustment.kind === "message_field") {
        /* only optional keys: role and content are the message */
        if (["role", "content"].includes(adjustment.field) || entry.dropMessageFields.has(adjustment.field)) return false;
        entry.dropMessageFields.add(adjustment.field);
        return true;
    }

    return false;
}


function toolProtocol(provider, request) {

    return learned.get(keyOf(provider, request))?.toolProtocol || null;
}


function learnToolProtocol(provider, request, protocol) {

    if (!["native", "envelope"].includes(protocol)) {
        return false;
    }

    const entry = entryFor(keyOf(provider, request));

    if (entry.toolProtocol === protocol) {
        return false;
    }

    entry.toolProtocol = protocol;
    return true;
}


function protocolFromMessage(message) {

    if (Array.isArray(message?.tool_calls) && message.tool_calls.length > 0) {
        return "native";
    }

    if (typeof message?.content !== "string") {
        return null;
    }

    try {
        const parsed = JSON.parse(message.content);
        return parsed && typeof parsed === "object" && typeof parsed.action === "string"
            ? "envelope"
            : null;
    } catch {
        return null;
    }
}


function retryToolProtocol(provider, request, failure) {

    if (request.tool_protocol !== "native") {
        return null;
    }

    const text = textOf(failure).toLowerCase();

    if (
        !REFUSAL.test(text) ||
        !/\b(tools|tool_calls|function calling)\b/i.test(text)
    ) {
        return null;
    }

    const entry = entryFor(keyOf(provider, request));

    if (entry.toolProtocol === "envelope") {
        return null;
    }

    entry.toolProtocol = "envelope";
    return "envelope";
}


function describeLearned() {

    return [...learned.entries()].map(([key, entry]) => ({
        target: key,
        dropped: [...entry.drop],
        max_tokens_field: entry.maxTokensField,
        dropped_message_fields: [...entry.dropMessageFields],
        ...(entry.toolProtocol ? { tool_protocol: entry.toolProtocol } : {})
    }));
}


function forgetLearned() {
    learned.clear();
}


module.exports = {
    adjustmentFor,
    applyLearned,
    applyLearnedWire,
    describeLearned,
    forgetLearned,
    learn,
    learnToolProtocol,
    protocolFromMessage,
    retryToolProtocol,
    toolProtocol,
    retryWire,
    wireMessages,
    wireView
};
