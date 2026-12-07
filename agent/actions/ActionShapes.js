"use strict";

/*
|--------------------------------------------------------------------------
| Common answer shapes (plan P3)
|--------------------------------------------------------------------------
|
| Small and local models answer in a handful of near-miss shapes. Each one
| below carries every piece of information the envelope needs, so it is
| rewritten to the canonical action instead of spending a correction
| request on it:
|
|   bare_call           {name, arguments} (or a list of them)
|   tool_parameters     {tool, parameters}
|   tool_call_tag       <tool_call>{...}</tool_call> (Hermes / Qwen)
|   single_call_object  tool_calls / delegations given as one object
|   missing_id          a tool call without an id
|   args_alias          args / parameters / input instead of arguments
|   trailing_comma      a comma before } or ]
|   final_without_type  response {content} without type
|   response_string     response given as a plain string
|   plain_text          text with no JSON and no tool-call attempt
|
| Nothing is guessed: a call is only built for a declared tool name, and
| text that contains a JSON object or a tool-call tag never becomes a
| final answer.
|--------------------------------------------------------------------------
*/

const ctx = require("./context");

const ARGUMENT_ALIASES = ["args", "parameters", "input", "params"];


function declared(name) {

    if (typeof name !== "string" || name === "") {
        return false;
    }

    const tools = ctx.toolsOf();

    /* without a bound registry (unit tests of the parser) any name passes;
       the validator still checks it against the real registry */
    return tools.length === 0 || tools.some(tool => tool.function && tool.function.name === name);
}


/* JSON with commas before a closing bracket, outside strings. */
function withoutTrailingCommas(text) {

    let out = "";
    let inString = false;
    let escaped = false;
    let changed = false;

    for (let index = 0; index < text.length; index++) {

        const character = text[index];

        if (inString) {
            out += character;
            if (escaped) escaped = false;
            else if (character === "\\") escaped = true;
            else if (character === "\"") inString = false;
            continue;
        }

        if (character === "\"") {
            inString = true;
            out += character;
            continue;
        }

        if (character === ",") {
            const rest = /^\s*([}\]])/.exec(text.slice(index + 1));
            if (rest) {
                changed = true;
                continue;
            }
        }

        out += character;
    }

    return changed ? out : null;
}


function lenientJson(text) {

    const fixed = withoutTrailingCommas(String(text || ""));

    if (fixed === null) {
        return null;
    }

    try {
        return JSON.parse(fixed);
    } catch {
        return null;
    }
}


function callLike(value) {

    if (!value || typeof value !== "object" || Array.isArray(value) || value.action) {
        return false;
    }

    const name = value.name || value.tool || value.tool_name || (value.function && value.function.name);

    return declared(name);
}


/* One call in the canonical shape; repairs are pushed onto `repairs`. */
function canonicalCall(call, index, repairs) {

    if (!call || typeof call !== "object" || Array.isArray(call)) {
        return call;
    }

    const out = { ...call };

    if (!out.name && out.function && typeof out.function === "object") {
        out.name = out.function.name;
        if (out.arguments === undefined) out.arguments = out.function.arguments;
        delete out.function;
    }

    if (!out.name && (out.tool || out.tool_name)) {
        out.name = out.tool || out.tool_name;
        delete out.tool;
        delete out.tool_name;
        repairs.add("tool_parameters");
    }

    if (out.arguments === undefined) {
        const alias = ARGUMENT_ALIASES.find(key => out[key] !== undefined);
        if (alias) {
            out.arguments = out[alias];
            delete out[alias];
            repairs.add(alias === "parameters" && repairs.has("tool_parameters") ? "tool_parameters" : "args_alias");
        }
    }

    if (typeof out.id !== "string" || out.id === "") {
        /* a prefix models never emit: `call_${n}` collides with an
           explicit id the same response already carries */
        out.id = `native_call_${index + 1}`;
        repairs.add("missing_id");
    }

    return out;
}


function toolCallEnvelope(calls, repairs) {

    return {
        version: "1.0",
        action: "tool_call",
        tool_calls: calls.map((call, index) => canonicalCall(call, index, repairs)),
        delegations: null,
        response: null,
        data: null,
        error: null,
        performed: null
    };
}


function finalEnvelope(text) {

    return {
        version: "1.0",
        action: "final",
        tool_calls: null,
        delegations: null,
        response: { type: "text", content: text },
        data: null,
        error: null,
        performed: null
    };
}


/*
| Rewrites a parsed value into the envelope. Returns { value, repairs }
| where repairs is the list of shape names applied (empty: untouched).
*/
function normalizeShape(value) {

    const repairs = new Set();

    if (Array.isArray(value) && value.length > 0 && value.every(callLike)) {
        repairs.add("bare_call");
        return { value: toolCallEnvelope(value, repairs), repairs: [...repairs] };
    }

    if (callLike(value)) {
        repairs.add(value.name ? "bare_call" : "tool_parameters");
        return { value: toolCallEnvelope([value], repairs), repairs: [...repairs] };
    }

    if (!value || typeof value !== "object" || Array.isArray(value)) {
        return { value, repairs: [] };
    }

    let action = value;

    if (value.action === "tool_call" && value.tool_calls && typeof value.tool_calls === "object") {

        let calls = value.tool_calls;

        if (!Array.isArray(calls)) {
            calls = [calls];
            repairs.add("single_call_object");
        }

        const fixed = calls.map((call, index) => canonicalCall(call, index, repairs));
        action = { ...value, tool_calls: fixed };
    }

    if (value.action === "delegate" && value.delegations && typeof value.delegations === "object" && !Array.isArray(value.delegations)) {
        action = { ...value, delegations: [value.delegations] };
        repairs.add("single_call_object");
    }

    if (value.action === "final") {

        if (typeof value.response === "string") {
            action = { ...value, response: { type: "text", content: value.response } };
            repairs.add("response_string");
        } else if (
            value.response && typeof value.response === "object" && !Array.isArray(value.response) &&
            value.response.type === undefined && typeof value.response.content === "string"
        ) {
            action = { ...value, response: { ...value.response, type: "text" } };
            repairs.add("final_without_type");
        }
    }

    return { value: repairs.size > 0 ? action : value, repairs: [...repairs] };
}


/* <tool_call>{"name": ..., "arguments": ...}</tool_call>, one or more. */
function fromToolCallTags(text) {

    if (typeof text !== "string" || !/<tool_call>/i.test(text)) {
        return null;
    }

    const calls = [];

    for (const match of text.matchAll(/<tool_call>\s*([\s\S]*?)\s*<\/tool_call>/gi)) {

        let parsed;

        try {
            parsed = JSON.parse(match[1]);
        } catch {
            parsed = lenientJson(match[1]);
        }

        if (!callLike(parsed)) {
            return null;
        }

        calls.push(parsed);
    }

    if (calls.length === 0) {
        return null;
    }

    const repairs = new Set(["tool_call_tag"]);

    return { value: toolCallEnvelope(calls, repairs), repairs: [...repairs] };
}


/* Text that is an answer, not a failed attempt at an action. */
function plainTextFinal(text, finishReason) {

    if (typeof text !== "string" || finishReason === "length") {
        return null;
    }

    const visible = text.replace(/<(think|thinking|reasoning)>[\s\S]*?<\/\1>/gi, " ").trim();

    if (visible === "" || /[{}]|<\/?tool_call>|```json/i.test(visible)) {
        return null;
    }

    return { value: finalEnvelope(visible), repairs: ["plain_text"] };
}


module.exports = {
    normalizeShape,
    lenientJson,
    fromToolCallTags,
    plainTextFinal
};
