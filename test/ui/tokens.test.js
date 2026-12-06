"use strict";

/*
| UI-6.1 (B1 final): every stylesheet reads the --s-* tokens only. The
| historical variable names and their alias block in tokens.css are gone,
| so there is exactly one source of colour in the app.
*/

const assert = require("assert");
const fs = require("fs");
const path = require("path");

const PUBLIC_DIR = path.join(__dirname, "..", "..", "web", "public");

const LEGACY = [
    "bg", "panel", "panel-2", "panel-3", "line", "line-soft", "text", "muted",
    "faint", "accent", "accent-2", "accent-ink", "accent-soft", "ok", "warn",
    "bad", "backdrop"
];

const results = [];


async function test(name, fn) {
    try {
        await fn();
        results.push({ name, ok: true });
        console.log(`  ok   ${name}`);
    } catch (error) {
        results.push({ name, ok: false, error });
        console.log(`  FAIL ${name}`);
        console.log(`       ${error.message}`);
    }
}


function stylesheets(dir) {

    const found = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === "vendor") continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) found.push(...stylesheets(full));
        else if (entry.name.endsWith(".css")) found.push(full);
    }
    return found;
}


async function main() {

    await test("no stylesheet reads the historical variable names", () => {
        const files = stylesheets(PUBLIC_DIR);
        assert.ok(files.length > 10, "stylesheets are found");
        for (const file of files) {
            const css = fs.readFileSync(file, "utf8");
            for (const name of LEGACY) {
                const used = new RegExp(`var\\(--${name}[),]`).test(css);
                assert.ok(!used, `${path.relative(PUBLIC_DIR, file)} still reads var(--${name})`);
            }
        }
    });

    await test("tokens.css ships no alias block", () => {
        const tokens = fs.readFileSync(path.join(PUBLIC_DIR, "styles", "tokens.css"), "utf8");
        assert.doesNotMatch(tokens, /Aliases:/);
        for (const name of LEGACY) {
            assert.ok(!new RegExp(`^\\s*--${name}:`, "m").test(tokens), `tokens.css still defines --${name}`);
        }
    });

    const failed = results.filter(item => !item.ok);
    console.log(`\n${results.length - failed.length}/${results.length} passed`);
    process.exit(failed.length === 0 ? 0 : 1);
}


main();
