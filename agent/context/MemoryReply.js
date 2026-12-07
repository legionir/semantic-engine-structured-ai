"use strict";

/*
|--------------------------------------------------------------------------
| Memory summariser replies
|--------------------------------------------------------------------------
|
| The summariser answers with a JSON object. A reply can arrive three
| ways: a plain string (older hosts and test doubles), or an object
| { text, finish_reason } from the runtime's summariseTranscript when it
| is asked for details. finish_reason "length" means the output token cap
| cut the reply off; that is its own failure, distinct from a model that
| answered prose, and a truncated object is cheaply repaired by cutting
| back to the last complete value and closing what is still open.
|--------------------------------------------------------------------------
*/

const TRUNCATED_REASONS = new Set(["length", "max_tokens"]);


function replyText(reply) {

    if (typeof reply === "string") {
        return reply;
    }

    return reply && typeof reply.text === "string"
        ? reply.text
        : null;
}


function wasTruncated(reply) {

    return Boolean(
        reply &&
        typeof reply === "object" &&
        TRUNCATED_REASONS.has(reply.finish_reason)
    );
}


function candidateOf(text) {

    const fenced = /```(?:json)?\s*([\s\S]*?)\s*```/i.exec(text);

    if (fenced) {
        return fenced[1].trim();
    }

    /* an unterminated fence: the cap cut the reply before its closing ``` */
    const open = /```(?:json)?\s*([\s\S]*)$/i.exec(text);

    return (open ? open[1] : text).trim();
}


function parseMemoryReply(text) {

    if (typeof text !== "string") {
        return null;
    }

    const candidate = candidateOf(text);

    const start = candidate.indexOf("{");
    const end = candidate.lastIndexOf("}");

    if (start === -1 || end <= start) {
        return null;
    }

    try {

        const parsed =
            JSON.parse(candidate.slice(start, end + 1));

        return parsed && typeof parsed === "object" && !Array.isArray(parsed)
            ? parsed
            : null;

    } catch {

        return null;
    }
}


/*
| Walks a JSON text that stopped early, remembering the last place where
| every open container held only complete values, then closes the
| containers still open at that place. Returns the parsed object or null.
*/

function repairTruncatedJson(text) {

    if (typeof text !== "string") {
        return null;
    }

    const candidate = candidateOf(text);
    const start = candidate.indexOf("{");

    if (start === -1) {
        return null;
    }

    const stack = [];
    let inString = false;
    let escaped = false;
    let cut = null;

    const markCut = index => {
        cut = { index, closers: stack.map(frame => frame.type === "{" ? "}" : "]").reverse().join("") };
    };

    for (let index = start; index < candidate.length; index += 1) {

        const char = candidate[index];
        const frame = stack[stack.length - 1];

        if (inString) {

            if (escaped) {
                escaped = false;
            } else if (char === "\\") {
                escaped = true;
            } else if (char === "\"") {
                inString = false;
                /* a finished value (not an object key) is a safe place to stop */
                if (frame && (frame.type === "[" || frame.expectKey === false)) {
                    markCut(index + 1);
                }
            }
            continue;
        }

        if (char === "\"") {
            inString = true;
        } else if (char === "{" || char === "[") {
            stack.push({ type: char, expectKey: char === "{" ? true : undefined });
            markCut(index + 1);
        } else if (char === "}" || char === "]") {
            stack.pop();
            markCut(index + 1);
            if (stack.length === 0) {
                break;
            }
        } else if (char === ":" && frame && frame.type === "{") {
            frame.expectKey = false;
        } else if (char === "," && frame && frame.type === "{") {
            frame.expectKey = true;
        }
    }

    if (!cut) {
        return null;
    }

    const body = candidate
        .slice(start, cut.index)
        .replace(/[\s,]+$/, "")
        .replace(/,(\s*)$/, "$1");

    /* a key whose value never arrived: drop the dangling `"key":` */
    const trimmed = body.replace(/,?\s*"[^"]*"\s*:\s*$/, "");

    try {

        const parsed = JSON.parse(`${trimmed}${cut.closers}`);

        return parsed && typeof parsed === "object" && !Array.isArray(parsed)
            ? parsed
            : null;

    } catch {

        return null;
    }
}


function holdsAnyItem(parsed) {

    return Object.values(parsed).some(value =>
        Array.isArray(value) &&
        value.some(item => typeof item === "string" && item.trim() !== "")
    );
}


/*
| { parsed, repaired } on success, { failure, kind } otherwise. kind is
| "truncated" when the output cap cut the reply and repair could not save
| it, "not_json" when the model answered something else.
*/

function readMemoryReply(reply) {

    const text = replyText(reply);
    const truncated = wasTruncated(reply);

    const parsed = truncated ? null : parseMemoryReply(text);

    if (parsed) {
        return { parsed, repaired: false };
    }

    const repaired = repairTruncatedJson(text);

    /* a repair that kept no item at all saved nothing worth absorbing */
    if (repaired && holdsAnyItem(repaired)) {
        return { parsed: repaired, repaired: true, truncated };
    }

    return truncated
        ? {
            kind: "truncated",
            failure: "the summariser reply was cut off at its output token cap (finish_reason length); raise MEMORY_SUMMARY_MAX_TOKENS"
        }
        : {
            kind: "not_json",
            failure: "the summariser did not return JSON"
        };
}


module.exports = {
    parseMemoryReply,
    repairTruncatedJson,
    readMemoryReply
};
