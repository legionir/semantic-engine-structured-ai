"use strict";

/*
|--------------------------------------------------------------------------
| Generation loops in a streamed answer
|--------------------------------------------------------------------------
|
| A model sometimes loses its place, most often while closing a JSON
| action whose strings hold escaped quotes or Windows paths, and then
| writes the same few characters (',"version":"1.0"}],' ...) until it hits
| its token limit — minutes of output nobody can use. The guard watches
| the tail of the streamed text and reports such a loop, so the request
| is stopped and retried at once instead.
|
| Two shapes count, both well beyond anything a real answer writes:
|   - the tail is one unit repeated exactly: at least LOOP.minRepeats copies
|     spanning at least LOOP.minSpan characters;
|   - the last LOOP.minLines non-empty lines hold at most LOOP.maxDistinct
|     different lines (a loop with small variations between copies).
|--------------------------------------------------------------------------
*/

/* the shape of a loop; tuned against every text file of this repository
   and its dependencies, none of which trips it */
const LOOP = Object.freeze({
    window: 4000,       /* characters of the tail that are looked at */
    checkEvery: 256,    /* new characters between two looks */
    maxUnit: 400,
    minSpan: 1200,
    minRepeats: 10,
    minLines: 40,
    maxDistinct: 4,
    minLineChars: 600
});


/* the shortest unit the tail repeats exactly, with how far the repetition reaches back */
function periodicTail(text) {

    const n = text.length;

    for (let unit = 1; unit <= LOOP.maxUnit && unit * LOOP.minRepeats <= n; unit++) {

        let same = 0;
        while (same < n - unit && text[n - 1 - same] === text[n - 1 - same - unit]) same++;

        const span = same + unit;
        if (span >= LOOP.minSpan && span / unit >= LOOP.minRepeats) {
            const sample = text.slice(n - unit);
            if (sample.trim() !== "") return { unit: sample, repeats: Math.floor(span / unit) };
        }
    }

    return null;
}


function repeatedLines(text) {

    const lines = text.split("\n").map(line => line.trim()).filter(Boolean).slice(0, -1).slice(-LOOP.minLines);

    if (lines.length < LOOP.minLines) return null;
    if (lines.reduce((sum, line) => sum + line.length, 0) < LOOP.minLineChars) return null;

    const distinct = new Set(lines);
    if (distinct.size > LOOP.maxDistinct) return null;

    return { unit: lines[lines.length - 1], repeats: lines.length };
}


/*
| RT-4/R8: a model stuck on the envelope often repeats one JSON key
| (',"title"' 126 times) instead of one identical block, which the exact
| shapes above read too slowly. Counting a key across the whole window
| misreads every healthy array of objects (a 40-step plan names "title"
| 40 times), so the count is per object level, as JsonRepair does: the
| real loop is the same key written again inside the same object, or the
| same string written back to back with nothing but commas between.
*/
const KEY_LOOP = Object.freeze({
    maxDuplicateKeys: 12,   /* repeats of one key inside one object */
    maxStringRun: 24        /* the same string token back to back */
});


function repeatedJsonKey(text) {

    /* the window starts anywhere: sync on the first key-looking quote */
    const start = text.search(/[{,\[]\s*"/);

    if (start < 0) return null;

    const n = text.length;
    const stack = [new Map()];
    let lastString = null;
    let run = 0;

    for (let i = start; i < n; i++) {

        const c = text[i];

        if (c === '"') {

            let j = i + 1;
            while (j < n && text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
            if (j >= n) break;

            const token = text.slice(i + 1, j);

            /* an escaped quote inside the token means the scan is out of
               step with the strings (JSON inside a string); the exact
               shapes above judge that text instead */
            if (token.includes('\\"')) {
                lastString = null;
                run = 0;
                i = j;
                continue;
            }
            let k = j + 1;
            while (k < n && /\s/.test(text[k])) k++;

            const keys = stack[stack.length - 1];

            if (text[k] === ":" && keys) {
                const seen = (keys.get(token) || 0) + 1;
                keys.set(token, seen);
                if (seen - 1 >= KEY_LOOP.maxDuplicateKeys) {
                    return { unit: `,"${token}"`, key: token, repeats: seen };
                }
            }

            run = token === lastString ? run + 1 : 1;
            lastString = token;

            if (run >= KEY_LOOP.maxStringRun && token.trim() !== "") {
                return { unit: `,"${token}"`, key: token, repeats: run };
            }

            i = j;
            continue;
        }

        if (c === "{" || c === "[") {
            stack.push(c === "{" ? new Map() : null);
        } else if (c === "}" || c === "]") {
            stack.pop();
            if (stack.length === 0) stack.push(new Map());
        }

        if (c !== "," && !/\s/.test(c)) {
            lastString = null;
            run = 0;
        }
    }

    return null;
}


/* a sentence for the abort reason, or null while the text looks normal */
function describeLoop(text) {

    const found = periodicTail(text) || repeatedLines(text);

    if (found) {
        const preview = found.unit.replace(/\s+/g, " ").trim().slice(0, 60);
        return `the model was stuck repeating the same text ("${preview}", ${found.repeats} times)`;
    }

    const keyLoop = repeatedJsonKey(text);

    if (keyLoop) {
        return `the model was stuck repeating the JSON key "${keyLoop.key.slice(0, 60)}" (${keyLoop.repeats} times)`;
    }

    return null;
}


class RepetitionGuard {

    constructor() {

        this.tail = "";
        this.pending = 0;
    }

    /* the next piece of answer text; returns the loop's description once one shows */
    push(text) {

        if (!text) return null;

        this.tail = (this.tail + text).slice(-LOOP.window);
        this.pending += text.length;

        if (this.pending < LOOP.checkEvery) return null;

        this.pending = 0;
        return describeLoop(this.tail);
    }
}


module.exports = { RepetitionGuard, describeLoop };
