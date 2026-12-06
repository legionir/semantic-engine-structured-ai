"use strict";

/*
|--------------------------------------------------------------------------
| JSON repair (RT-4, R8/R12)
|--------------------------------------------------------------------------
|
| A model looping on the envelope writes the same JSON key many times
| (',"title"' 126 times). JSON.parse survives duplicate keys (the last
| value wins), so duplicates alone never break the parse — but an answer
| bloated by them can trip the repetition guard mid-object, and a repaired
| argument string is what the retry validator should see. This module
| removes duplicate keys per object level, keeping the first value: a
| loop's later copies carry no new information.
|
| JSON.parse keeps the LAST copy of a duplicate key, so the two only agree
| when this pass runs first: ActionParser.parseToolArguments runs it before
| its first JSON.parse (review #17), never only after a parse failed.
|
| The scan is string-aware and depth-aware, so legitimate repeated keys in
| sibling objects (one "title" per plan step) are never touched.
|--------------------------------------------------------------------------
*/


/* the index just past the JSON value that starts at position `from` */
function endOfValue(text, from) {

    let index = from;

    while (index < text.length && /\s/.test(text[index])) index++;

    const ch = text[index];

    if (ch === '"') {

        index++;

        while (index < text.length) {

            if (text[index] === "\\") {
                index += 2;
                continue;
            }

            if (text[index] === '"') {
                return index + 1;
            }

            index++;
        }

        return index;
    }

    if (ch === "{" || ch === "[") {

        const open = ch;
        const close = ch === "{" ? "}" : "]";
        let depth = 0;

        while (index < text.length) {

            const current = text[index];

            if (current === '"') {
                index = endOfValue(text, index);
                continue;
            }

            if (current === open) depth++;
            if (current === close) {

                depth--;

                if (depth === 0) {
                    return index + 1;
                }
            }

            index++;
        }

        return index;
    }

    /* number, true, false, null */
    while (index < text.length && /[^\s,}\]]/.test(text[index])) index++;

    return index;
}


/*
| Returns the repaired text, or null when nothing was removed.
*/
function removeDuplicateKeys(text) {

    if (typeof text !== "string" || text === "") {
        return null;
    }

    let repaired = false;
    let out = "";
    const seenPerObject = [new Set()];

    let index = 0;

    while (index < text.length) {

        const ch = text[index];

        if (ch === "{") {
            seenPerObject.push(new Set());
            out += ch;
            index++;
            continue;
        }

        if (ch === "}") {
            seenPerObject.pop();
            out += ch;
            index++;
            continue;
        }

        if (ch !== '"') {
            out += ch;
            index++;
            continue;
        }

        /* a string: a key when a colon follows at this object level */
        let end = index + 1;

        while (end < text.length) {

            if (text[end] === "\\") {
                end += 2;
                continue;
            }

            if (text[end] === '"') {
                break;
            }

            end++;
        }

        const raw = text.slice(index, end + 1);

        let colon = end + 1;

        while (colon < text.length && /\s/.test(text[colon])) colon++;

        const isKey =
            text[colon] === ":" &&
            seenPerObject.length > 0 &&
            seenPerObject[seenPerObject.length - 1] !== null;

        if (!isKey) {
            out += raw;
            index = end + 1;
            continue;
        }

        const key = raw.slice(1, -1);
        const seen = seenPerObject[seenPerObject.length - 1];

        if (!seen.has(key)) {

            seen.add(key);
            out += raw;
            index = end + 1;
            continue;
        }

        /* duplicate key: drop the pair, and the comma that kept it seated */
        repaired = true;

        const valueEnd = endOfValue(text, colon + 1);

        let next = valueEnd;

        while (next < text.length && /\s/.test(text[next])) next++;

        if (text[next] === ",") {

            index = next + 1;

        } else {

            /* last member of the object: the previous comma must go */
            out = out.replace(/,\s*$/, "");

            index = valueEnd;
        }
    }

    return repaired ? out : null;
}


module.exports = { removeDuplicateKeys, endOfValue };
