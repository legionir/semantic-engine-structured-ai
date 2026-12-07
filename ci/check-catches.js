#!/usr/bin/env node
"use strict";

/*
|--------------------------------------------------------------------------
| Swallowed errors (plan D9)
|--------------------------------------------------------------------------
|
| An empty catch hides a failure. The audit counted 159 in the runtime
| code (120 empty catch blocks, 39 `.catch(() => …)` handlers that drop
| the error). Important failures are now logged, routine cleanup goes
| through agent/runtime/BestEffort.js, and what is left says why.
|
| This check keeps it that way:
|   1. every empty catch block carries a comment with its reason;
|   2. every swallowing `.catch(() => …)` has a comment on its line or
|      the line above;
|   3. the total stays within the budget (what plan P2 left, plus one
|      slot of headroom — the count may fall, never creep back up).
|
| node ci/check-catches.js [--list]
|--------------------------------------------------------------------------
*/

const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const SCANNED = ["agent", "web/server", "bin", "ci"];
const SKIPPED = new Set(["node_modules", "vendor"]);

/* after plan P2: 38 swallowed errors remain; the budget locks that in */
function budget() { return 39; }


function files() {

    const found = [];

    const walk = directory => {
        for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
            const full = path.join(directory, entry.name);
            if (entry.isDirectory()) {
                if (!SKIPPED.has(entry.name)) walk(full);
            } else if (entry.name.endsWith(".js")) {
                found.push(full);
            }
        }
    };

    for (const root of SCANNED) {
        const full = path.join(ROOT, root);
        if (fs.existsSync(full)) walk(full);
    }

    return found;
}


/* the source with strings and comments blanked (same length), so braces
   and keywords inside them are never mistaken for code */
function codeOnly(source) {

    const out = source.split("");
    let i = 0;

    const blank = (from, to) => {
        for (let k = from; k < to; k++) if (out[k] !== "\n") out[k] = " ";
    };

    while (i < source.length) {
        const c = source[i];
        const next = source[i + 1];

        if (c === "/" && next === "/") {
            const end = source.indexOf("\n", i);
            const stop = end === -1 ? source.length : end;
            blank(i, stop);
            i = stop;
        } else if (c === "/" && next === "*") {
            const end = source.indexOf("*/", i + 2);
            const stop = end === -1 ? source.length : end + 2;
            blank(i, stop);
            i = stop;
        } else if (c === "\"" || c === "'" || c === "`") {
            let k = i + 1;
            while (k < source.length && source[k] !== c) k += source[k] === "\\" ? 2 : 1;
            blank(i + 1, k);
            i = k + 1;
        } else {
            i++;
        }
    }

    return out.join("");
}


function lineOf(source, index) {

    return source.slice(0, index).split("\n").length;
}


function scan(file) {

    const source = fs.readFileSync(file, "utf8");
    const code = codeOnly(source);
    const relative = path.relative(ROOT, file);
    const found = [];

    /* empty catch blocks: catch [(e)] { <only comments> } */
    for (const match of code.matchAll(/\bcatch\s*(\([^)]*\))?\s*\{/g)) {

        const open = match.index + match[0].length - 1;
        let depth = 0;
        let close = -1;

        for (let k = open; k < code.length; k++) {
            if (code[k] === "{") depth++;
            else if (code[k] === "}" && --depth === 0) { close = k; break; }
        }

        if (close === -1 || code.slice(open + 1, close).trim() !== "") continue;

        const body = source.slice(open + 1, close);

        found.push({
            file: relative,
            line: lineOf(source, match.index),
            kind: "block",
            reasoned: /\/\*[\s\S]*?\S[\s\S]*?\*\/|\/\/\s*\S/.test(body)
        });
    }

    /* handlers that drop the error: .catch(() => {}) / .catch(() => null) */
    const lines = source.split("\n");
    for (const match of code.matchAll(/\.catch\(\s*\(\s*\w*\s*\)\s*=>\s*(\{\s*\}|null|undefined|false|true|\[\s*\]|0|""|''|``)\s*\)/g)) {

        const line = lineOf(source, match.index);
        const nearby = `${lines[line - 2] || ""}\n${lines[line - 1]}`;

        found.push({
            file: relative,
            line,
            kind: "handler",
            reasoned: /\/\*[\s\S]*?\*\/|\/\/\s*\S/.test(nearby)
        });
    }

    return found;
}


function report() {

    const all = files().flatMap(scan);

    return {
        all,
        unexplained: all.filter(entry => !entry.reasoned),
        total: all.length,
        budget: budget()
    };
}


if (require.main === module) {

    const result = report();

    if (process.argv.includes("--list")) {
        for (const entry of result.all) console.log(`${entry.file}:${entry.line}\t${entry.kind}${entry.reasoned ? "" : "\tNO REASON"}`);
    }

    for (const entry of result.unexplained) {
        console.error(`${entry.file}:${entry.line}: an empty ${entry.kind === "block" ? "catch block" : ".catch handler"} needs a comment saying why`);
    }

    if (result.total > result.budget) {
        console.error(`${result.total} swallowed errors; the budget is ${result.budget}. Log the failure or use agent/runtime/BestEffort.js.`);
    }

    console.log(`swallowed errors: ${result.total}/${result.budget}, unexplained: ${result.unexplained.length}`);
    process.exit(result.unexplained.length === 0 && result.total <= result.budget ? 0 : 1);
}


module.exports = { report, scan, codeOnly, budget };
