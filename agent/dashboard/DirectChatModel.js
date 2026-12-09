"use strict";

/*
|--------------------------------------------------------------------------
| Direct chat: what goes to the model and what comes back
|--------------------------------------------------------------------------
|
| Split from DirectChat.js (500-line limit): a stored message as model
| content, the answer's text, and the failure line the chat shows.
|--------------------------------------------------------------------------
*/

const BestEffort = require("../runtime/BestEffort");


function modelContent(message, imagesAllowed) {

    const parts = [{ type: "text", text: message.content || "" }];

    for (const file of message.attachments || []) {

        if (file.kind === "text") {
            parts.push({ type: "text", text: `\n\nAttached file ${file.name}:\n\`\`\`\n${file.data}\n\`\`\`` });
        } else if (imagesAllowed) {
            parts.push({ type: "image_url", image_url: { url: `data:${file.type};base64,${file.data}` } });
        } else {
            parts.push({ type: "text", text: `\n\n[image ${file.name} not sent: image input is off for this model]` });
        }
    }

    return parts.length === 1 ? parts[0].text : parts;
}


function answerText(response) {

    const content = response?.choices?.[0]?.message?.content;

    if (typeof content === "string") return unwrapEnvelope(content);
    if (Array.isArray(content)) return unwrapEnvelope(content.map(part => part?.text || "").join(""));

    return "";
}


/*
| A model (or gateway) used to the agent contract sometimes answers the
| plain chat with the structured envelope anyway — {"action":"final",
| "response":{"content":"…"}}. Show the answer inside it, not the JSON.
| Anything else, including JSON the user asked for, is left as written.
*/
function unwrapEnvelope(text) {

    const trimmed = text.trim();

    if (!trimmed.startsWith("{") || !trimmed.includes("\"action\"")) return text;

    /* not JSON after all: parseJson hands back null and the raw text stays */
    const envelope = BestEffort.parseJson(trimmed);
    const answer = envelope?.response?.content;

    if (envelope?.action === "final" && typeof answer === "string" && answer.trim()) return answer;

    return text;
}


/* a saved choice whose first segment is no provider: say how to fix it */
function failureText(error, chosen) {

    const unknownProvider = error && (error.code === "unknown_provider" || /unknown provider/i.test(String(error.message || "")));
    const hint = unknownProvider && chosen
        ? ` The saved model "${chosen.slice(0, 120)}" does not name a configured provider: choose the model again from the picker.`
        : "";

    return `The model request failed: ${String(error?.message || error).slice(0, 500)}${hint}`;
}


module.exports = { modelContent, answerText, unwrapEnvelope, failureText };
