"use strict";

/*
| Plan P8: no outgoing request without an end. Every fetch( call under
| agent/ passes a signal (AbortSignal.timeout, or a controller with a
| timer), or is listed below with the reason it does not need one. A new
| bare fetch fails this test until it gets a signal or a documented entry.
|
| Model and registry requests go through providers/HttpTransport (proxy and
| timeouts); the discussion caller and the MCP registry client use it too.
*/

const assert = require("assert");
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..", "..", "agent");

/* "file:line" -> why this fetch may run without a signal */
const ALLOWLIST = new Map([]);

function sources(dir) {
    const found = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) found.push(...sources(full));
        else if (entry.name.endsWith(".js")) found.push(full);
    }
    return found;
}

/* the text of a call's arguments, from its "(" to the matching ")" */
function argumentsAt(text, open) {
    let depth = 0;
    for (let index = open; index < text.length; index++) {
        if (text[index] === "(") depth++;
        if (text[index] === ")" && --depth === 0) return text.slice(open + 1, index);
    }
    return text.slice(open + 1);
}

let passed = 0;
let total = 0;

function test(name, fn) {
    total++;
    try {
        fn();
        passed++;
        console.log(`  ok   ${name}`);
    } catch (error) {
        console.log(`  FAIL ${name}\n       ${error.message}`);
    }
}

const calls = [];

for (const file of sources(ROOT)) {
    const text = fs.readFileSync(file, "utf8");
    const pattern = /(?<![\w.])fetch\s*\(/g;
    for (let match; (match = pattern.exec(text)) !== null;) {
        const line = text.slice(0, match.index).split("\n").length;
        const lineText = text.split("\n")[line - 1];
        /* prose: "this Node.js version has no fetch()" and comments */
        if (/^\s*(\/\/|\*|\|)/.test(lineText) || /no fetch\(\)/.test(lineText)) continue;
        const args = argumentsAt(text, match.index + match[0].length - 1);
        calls.push({ where: `${path.relative(path.dirname(ROOT), file)}:${line}`, args });
    }
}

test("the scan finds the known fetch calls", () => {
    assert.ok(calls.length >= 3, `${calls.length} calls`);
});

test("every fetch( under agent/ has a signal or a documented reason", () => {
    const bare = calls.filter(call => !/\bsignal\b/.test(call.args) && !ALLOWLIST.has(call.where));
    assert.deepEqual(bare.map(call => call.where), []);
});

test("every allowlist entry still points at a fetch call and says why", () => {
    for (const [where, reason] of ALLOWLIST) {
        assert.ok(calls.some(call => call.where === where), `${where} is stale`);
        assert.ok(String(reason).length > 20, `${where} needs a reason`);
    }
});

test("the registry client and the discussion caller use the shared transport", () => {
    for (const file of ["mcp/McpRegistryClient.js", "discussion/index.js"]) {
        const text = fs.readFileSync(path.join(ROOT, file), "utf8");
        assert.match(text, /httpTransport\.request\(/, file);
        assert.doesNotMatch(text, /(?<![\w.])fetch\s*\(/, `${file} calls fetch directly`);
    }
});

console.log(`\n${passed}/${total} passed`);
process.exit(passed === total ? 0 : 1);
