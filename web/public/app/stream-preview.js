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

    const next = {
        ...waiting,
        structured: waiting.structured ?? (head ? head.startsWith("{") : undefined),
        text: text.slice(-KEEP.text),
        reasoning: ((waiting.reasoning || "") + (event.reasoning || "")).slice(-KEEP.reasoning)
    };

    /* the seconds are counted from the first thing the stream says, not
       from the moment the request went out (the bubble draws nothing
       before that, so its timer must not run either) */
    if (!next.countSince && (String(next.text || "").trim() || String(next.reasoning || "").trim())) {
        next.countSince = event.at || Date.now();
    }

    return next;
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


/*
| The tool call a structured answer is writing, read from the raw stream:
| its tool and its path (both may still be partial). The waiting bubble
| shows them as one line, "fs_edit → src/app.js"; the arguments themselves
| are shown only for fs_write, whose content is what the user waits for.
| Keys inside a JSON string are escaped (\"name\"), so they never match.
*/
export function streamingCall(text) {

    const raw = String(text || "");
    const calls = raw.indexOf("\"tool_calls\"");
    if (calls === -1) return null;

    /* only the tool_calls array itself: a "name" in "delegations", "data"
       or anywhere after it is not a call being written, and a final answer
       (tool_calls: null) has no call at all — returning {tool: null} for it
       used to suppress the content the user waits for */
    const rest = raw.slice(calls);
    const boundary = rest.indexOf("\"delegations\"");
    const scope = boundary === -1 ? rest : rest.slice(0, boundary);
    const name = /"name"\s*:\s*"([^"\\]*)"/g;
    let call = { tool: null, path: null, from: 0 };
    for (let match; (match = name.exec(scope)) !== null;) call = { tool: match[1], path: null, from: name.lastIndex };
    if (call.tool === null) return null;

    const target = /"path"\s*:\s*"((?:[^"\\]|\\.)*)/.exec(scope.slice(call.from));
    if (target) call.path = target[1].replace(/\\([\\"/])/g, "$1");

    return { tool: call.tool, path: call.path };
}
