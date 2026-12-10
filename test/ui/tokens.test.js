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

    const read = file => fs.readFileSync(file, "utf8");
    const tokensCss = read(path.join(PUBLIC_DIR, "styles", "tokens.css"));
    const others = () => stylesheets(PUBLIC_DIR).filter(file => !file.endsWith(`${path.sep}tokens.css`) && !file.includes(`${path.sep}vendor${path.sep}`));

    await test("every var(--s-*) a stylesheet reads is defined in tokens.css (review #18)", () => {
        const defined = new Set([...tokensCss.matchAll(/^\s*(--s-[a-z0-9-]+)\s*:/gm)].map(match => match[1]));
        assert.ok(defined.has("--s-ok-soft") && defined.has("--s-focus-ring"), "the state tints are tokens");
        const missing = [];
        for (const file of stylesheets(PUBLIC_DIR)) {
            for (const match of read(file).matchAll(/var\((--s-[a-z0-9-]+)/g)) {
                if (!defined.has(match[1])) missing.push(`${path.relative(PUBLIC_DIR, file)}: ${match[1]}`);
            }
        }
        assert.deepStrictEqual(missing, []);
    });

    /* review #19: the state tints moved into tokens (250 literals before,
       92 after); what is left may only shrink. Lower CEILING when you
       migrate more, never raise it.
       2026-12-10: vendor/ excluded (third-party, must not edit), login
       overlay on --s-bg; 58 left, all single-use hand glows/shadows and
       the dark login palette (needs a maintainer call: per-glow tokens
       vs a documented exception list).
       2026-12-11 (UI-6.1): those 58 moved into tokens.css as
       theme-independent --s-tint-* / --s-login-* tokens (same values), so
       the ceiling is 0: every colour is a token. */
    const CEILING = 0;

    await test(`hard-coded colours outside tokens.css stay at or under ${CEILING} (review #19)`, () => {
        const literal = /#[0-9a-fA-F]{3,8}\b|rgba?\([^)]*\)|hsla?\([^)]*\)/g;
        let count = 0;
        for (const file of others()) {
            const css = read(file).replace(/\/\*[\s\S]*?\*\//g, "");
            count += [...css.matchAll(literal)].filter(match => !match[0].includes("var(")).length;
        }
        assert.ok(count <= CEILING, `${count} colour literals outside tokens.css (ceiling ${CEILING}); use a --s-* token`);
        for (const tint of ["255, 107, 125", "62, 207, 154", "240, 184, 76"]) {
            for (const file of ["panels.css", "panels-chat.css", "workbench.css", "workbench-approval.css", "workbench-chat.css", "projects.css", "dialogs.css", "dialogs-discussion.css", "dialogs-commands.css"]) {
                assert.ok(!read(path.join(PUBLIC_DIR, "styles", file)).includes(`rgba(${tint}, .45)`), `${file} still hand-picks rgba(${tint}, .45)`);
            }
        }
    });

    await test("every url() a stylesheet loads from the app exists, the UI font included (review #17)", () => {
        const missing = [];
        for (const file of stylesheets(PUBLIC_DIR)) {
            for (const match of read(file).matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/g)) {
                const ref = match[1];
                if (/^(data:|https?:|#)/.test(ref)) continue;
                const target = ref.startsWith("/") ? path.join(PUBLIC_DIR, ref) : path.resolve(path.dirname(file), ref);
                if (!fs.existsSync(target)) missing.push(`${path.relative(PUBLIC_DIR, file)}: ${ref}`);
            }
        }
        assert.deepStrictEqual(missing, []);
        const manifest = JSON.parse(read(path.join(PUBLIC_DIR, "vendor", "manifest.json")));
        assert.strictEqual(manifest.files["fonts/plus-jakarta-sans.woff2"]?.license, "OFL-1.1", "the font is pinned with its licence");
        assert.match(read(path.join(PUBLIC_DIR, "vendor", "LICENSES.md")), /plus-jakarta-sans@/);
    });

    const rules = (css, selector) => {
        const found = [];
        let at = 0;
        while ((at = css.indexOf(selector, at)) >= 0) {
            const open = css.indexOf("{", at);
            const before = css.slice(at + selector.length, open);
            if (/^[\s]*$/.test(before)) found.push(css.slice(open, css.indexOf("}", open)));
            at = open;
        }
        return found.join("\n");
    };

    await test("touch controls are at least 44px: file remove, Retry, status chips, provider Copy, Jump to latest (review #16)", () => {
        const css = [
            "styles/home.css", "styles/home-mobile.css", "styles/home-mobile-chat.css", "styles/home-dashboard.css", "styles/controls.css"
        ].map(file => read(path.join(PUBLIC_DIR, file))).join("\n");
        for (const selector of [".chat-file-remove", ".chat-retry", ".home-chip", ".provider-key-copy", ".chat-jump"]) {
            assert.match(rules(css, selector), /min-height: (var\(--tap-min\)|44px)/, `${selector} has a 44px minimum height`);
        }
        assert.match(rules(css, ".chat-file-remove"), /min-width: var\(--tap-min\)/, "the × is a square target");
    });

    await test("the chat box is 16px on touch screens, so iOS does not zoom on focus (review #24)", () => {
        const css = ["home-mobile.css", "home-mobile-chat.css"].map(file => read(path.join(PUBLIC_DIR, "styles", file))).join("\n");
        assert.match(css, /@media \(pointer: coarse\) \{\s*\.chat-input \{ font-size: 16px; \}/);
    });

    const failed = results.filter(item => !item.ok);
    console.log(`\n${results.length - failed.length}/${results.length} passed`);
    process.exit(failed.length === 0 ? 0 : 1);
}


main();
