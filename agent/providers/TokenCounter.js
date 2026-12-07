"use strict";

/*
|--------------------------------------------------------------------------
| Token counting (roadmap P1-1)
|--------------------------------------------------------------------------
|
| Anthropic and Gemini expose a count endpoint, which their adapters use
| (countTokens -> { tokens, method: "native" }). Every other provider, and
| any native count that fails, falls back to this estimate: about four
| ASCII characters per token, about two for other scripts (Persian, CJK,
| ...), a small per-message overhead and a flat cost per image. Tool and
| response-format schemas are included as serialized request metadata.
|--------------------------------------------------------------------------
*/

const { partsOf, toolCallsOf } = require("./Messages");


function estimateTokens(text) {

    const value = String(text || "");

    if (value === "") {
        return 0;
    }

    let ascii = 0;
    let other = 0;

    for (const character of value) {

        if (character.charCodeAt(0) < 128) {
            ascii++;
        } else {
            other++;
        }
    }

    return Math.ceil(ascii / 4 + other / 2);
}


function estimateRequestTokens(request) {

    const messages = Array.isArray(request && request.messages) ? request.messages : [];

    let total = 0;

    for (const message of messages) {

        total += 4;

        for (const part of partsOf(message && message.content)) {
            total += part.type === "text" ? estimateTokens(part.text) : 765;
        }

        for (const call of toolCallsOf(message)) {
            total += estimateTokens(call.name) + estimateTokens(call.arguments);
        }
    }

    if (Array.isArray(request && request.tools) && request.tools.length > 0) {
        total += estimateTokens(JSON.stringify(request.tools));
    }

    const responseFormat = request && (request.response_format || request.responseFormat);
    if (responseFormat) {
        total += estimateTokens(JSON.stringify(responseFormat));
    }

    return total;
}


/*
| Where the input tokens of a request come from, estimated the same way:
| the system prompt, the tool catalogue, the conversation before the
| latest user message, and that message itself. The sections never sum
| exactly to a provider's prompt_tokens (different tokenizers) — they
| are the honest split of what was sent.
*/
function estimateRequestSections(request) {

    const messages = Array.isArray(request && request.messages) ? request.messages : [];

    let lastUser = -1;

    for (let index = messages.length - 1; index >= 0; index--) {
        if (messages[index] && messages[index].role === "user") {
            lastUser = index;
            break;
        }
    }

    const sections = { system: 0, tools: 0, history: 0, user: 0 };

    messages.forEach((message, index) => {

        let tokens = 0;

        for (const part of partsOf(message && message.content)) {
            tokens += part.type === "text" ? estimateTokens(part.text) : 765;
        }

        for (const call of toolCallsOf(message)) {
            tokens += estimateTokens(call.name) + estimateTokens(call.arguments);
        }

        if (message && message.role === "system") sections.system += tokens;
        else if (index === lastUser) sections.user += tokens;
        else sections.history += tokens;
    });

    if (Array.isArray(request && request.tools) && request.tools.length > 0) {
        sections.tools = estimateTokens(JSON.stringify(request.tools));
    }

    const responseFormat = request && (request.response_format || request.responseFormat);

    if (responseFormat) {
        sections.format = estimateTokens(JSON.stringify(responseFormat));
    }

    return sections;
}


module.exports = {
    estimateTokens,
    estimateRequestTokens,
    estimateRequestSections
};
