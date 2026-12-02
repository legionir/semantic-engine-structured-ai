/*
| The waiting bubble's preview of an answer that is still being streamed
| (plan P5). Pure functions; no DOM.
|
| appendModelDelta() keeps the text received so far. Whether the answer is
| a structured JSON action is decided once, from its first characters, and
| remembered: the text kept is capped, and once the opening brace had been
| cut off, the preview used to fall back to showing the raw JSON tail.
*/

const KEEP = Object.freeze({ text: 100000, reasoning: 4000 });

export function appendModelDelta(waiting, event) {

    const text = (waiting.text || "") + (event.text || "");
    const head = text.trimStart();

    return {
        ...waiting,
        structured: waiting.structured ?? (head ? head.startsWith("{") : undefined),
        text: text.slice(-KEEP.text),
        reasoning: ((waiting.reasoning || "") + (event.reasoning || "")).slice(-KEEP.reasoning)
    };
}


/*
| What a streamed answer has said so far. A structured answer is a JSON
| action, so the text of its content field is shown rather than the braces
| (nothing while it is writing a tool call); anything else is shown as it
| arrives.
*/
export function partialAnswer(text, structured) {

    const raw = String(text || "");

    if (!(structured ?? raw.trimStart().startsWith("{"))) return raw.trim();

    const field = /"(?:content|message|answer)"\s*:\s*"/g;
    let start = -1;
    for (let match; (match = field.exec(raw)) !== null;) start = field.lastIndex;
    if (start === -1) return "";

    const rest = raw.slice(start);
    const end = rest.search(/(?<!\\)"/);
    return (end === -1 ? rest : rest.slice(0, end))
        .replace(/\\n/g, "\n").replace(/\\t/g, "\t").replace(/\\(["\\/])/g, "$1").trim();
}
