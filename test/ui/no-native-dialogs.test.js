"use strict";

/*
| F0-3 / B12 lock-in (no browser needed).
| Destructive actions use Toast + Undo, never native dialogs: no confirm(),
| alert() or prompt() call may remain in first-party code under web/public
| (phase-6 rule). web/public/vendor/** is excluded: third-party bundles.
| Known exception there: xterm.module.js link-click guard
| (confirm('Do you want to navigate to ...')) — library security prompt.
*/

const assert = require("assert");
const fs = require("fs");
const path = require("path");

const PUBLIC_DIR = path.join(__dirname, "..", "..", "web", "public");
const CALL = /\b(confirm|alert|prompt)\s*\(/g;

function collect(dir, acc) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) collect(full, acc);
        else if (entry.isFile() && /\.(js|html)$/.test(entry.name)) acc.push(full);
    }
    return acc;
}

const results = [];

async function test(name, fn) {
    try {
        await fn();
        results.push({ name, ok: true });
        console.log("  ok   " + name);
    } catch (error) {
        results.push({ name, ok: false, error });
        console.log("  FAIL " + name);
        console.log("       " + error.message);
    }
}

async function main() {
    await test("no native dialog calls under web/public", () => {
        const hits = [];
        for (const file of collect(PUBLIC_DIR, []).filter((f) => !f.split(require("path").sep).includes("vendor"))) {
            const text = fs.readFileSync(file, "utf8");
            const rel = path.relative(PUBLIC_DIR, file);
            for (const m of text.matchAll(CALL)) {
                const line = text.slice(0, m.index).split("\n").length;
                hits.push(rel + ":" + line + ": " + m[1] + "()");
            }
        }
        assert.deepStrictEqual(hits, [], "native dialog calls must not exist:\n" + hits.join("\n"));
    });

    const failed = results.filter((r) => !r.ok);
    console.log("\n" + (results.length - failed.length) + "/" + results.length + " passed");
    process.exit(failed.length === 0 ? 0 : 1);
}

main();
