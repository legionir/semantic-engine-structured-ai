"use strict";

/*--------------------------------------------------------------------------
| UI-7.2: the token contrast gate is pure math over tokens.css.
|--------------------------------------------------------------------------*/

const assert = require("assert");
const path = require("path");

const gate = require(path.join("..", "..", "ci", "visual", "contrast-check.js"));

const results = [];

function test(name, fn) {

    try {
        fn();
        results.push(true);
        console.log(`  ok   ${name}`);
    } catch (error) {
        results.push(false);
        console.log(`  FAIL ${name}\n       ${error.message}`);
    }
}

test("black on white is 21:1, same on same is 1:1", () => {

    const black = { r: 0, g: 0, b: 0, a: 1 };
    const white = { r: 255, g: 255, b: 255, a: 1 };

    assert.equal(gate.ratio(black, white), 21);
    assert.equal(gate.ratio(white, white), 1);
});

test("colors parse from hex and rgba()", () => {

    assert.deepEqual(gate.parseColor("#ffffff"), { r: 255, g: 255, b: 255, a: 1 });
    assert.deepEqual(gate.parseColor("#000"), { r: 0, g: 0, b: 0, a: 1 });
    assert.deepEqual(gate.parseColor("rgba(10, 20, 30, .5)"), { r: 10, g: 20, b: 30, a: 0.5 });
    assert.equal(gate.parseColor("var(--s-text)"), null);
});

test("a translucent fill is measured composited over its background", () => {

    const bg = { r: 10, g: 14, b: 23, a: 1 };
    const soft = { r: 255, g: 107, b: 125, a: 0.09 };
    const flat = gate.composite(soft, bg);

    assert.ok(flat.a === 1, "opaque after compositing on the page");
    assert.ok(flat.r > bg.r && flat.b > bg.b, "the tint lightens the page");
});

test("check() grades the documented pairs in both themes", () => {

    const css = ":root { --s-bg: #000000; --s-text: #ffffff; --s-surface: #000000; --s-surface-2: #000000; --s-text-muted: #ffffff; --s-text-faint: #ffffff; --s-accent: #000000; --s-accent-ink: #ffffff; --s-ok-strong: #ffffff; --s-ok-soft: #000000; --s-bad-strong: #666666; --s-bad-soft: #000000; --s-warn: #ffffff; }"
        + ':root[data-theme="light"] { --s-bg: #ffffff; --s-text: #777777; --s-surface: #ffffff; --s-surface-2: #ffffff; --s-text-muted: #000000; --s-text-faint: #000000; --s-accent: #000000; --s-accent-ink: #ffffff; --s-ok-strong: #000000; --s-ok-soft: #ffffff; --s-bad-strong: #000000; --s-bad-soft: #ffffff; --s-warn: #000000; }';

    const rows = gate.check(gate.parseThemes(css));
    const byKey = Object.fromEntries(rows.map(row => [`${row.theme}:${row.fg}:${row.bg}`, row]));

    assert.equal(byKey["dark:--s-text:--s-bg"].status, "pass");
    assert.equal(byKey["dark:--s-bad-strong:--s-bad-soft"].status, "fail", "mid grey on black misses 4.5");
    assert.equal(byKey["light:--s-text:--s-bg"].status, "fail", "mid grey on white misses 4.5");
    assert.equal(byKey["dark:--s-text:--s-code-well"].status, "unresolved", "an undefined token is reported, not passed");
});

test("form-control edges are held to 3:1 (WCAG 1.4.11), not 4.5", () => {

    const edge = gate.PAIRS.filter(([fg]) => fg === "--s-line-strong");
    assert.ok(edge.length >= 3, "the control edge is checked on several surfaces");
    assert.ok(edge.every(([, , bar]) => bar === gate.BAR_UI && bar === 3));

    const css = ":root { --s-bg: #000000; --s-surface: #000000; --s-surface-2: #000000; --s-surface-3: #000000; --s-line-strong: #5a5a5a; }"
        + ' :root[data-theme="light"] { --s-bg: #ffffff; --s-surface: #ffffff; --s-surface-2: #ffffff; --s-surface-3: #ffffff; --s-line-strong: #bbbbbb; }';
    const rows = gate.check(gate.parseThemes(css)).filter(row => row.fg === "--s-line-strong");

    assert.ok(rows.filter(row => row.theme === "dark").every(row => row.status === "pass"), "#5a5a5a on black is 3:1+");
    assert.ok(rows.filter(row => row.theme === "light").every(row => row.status === "fail"), "#bbbbbb on white is under 3:1");
});

test("a theme block ends at its brace: a scoped rule after it does not leak in", () => {

    const css = ":root { --s-line: #111111; } input { --s-line: var(--s-line-strong); }"
        + ' :root[data-theme="light"] { --s-line: #eeeeee; } select { --s-line: var(--x); }';
    const themes = gate.parseThemes(css);

    assert.equal(themes.dark["--s-line"], "#111111");
    assert.equal(themes.light["--s-line"], "#eeeeee");
});

const passed = results.filter(Boolean).length;
console.log(`\n${passed}/${results.length} passed`);
process.exit(passed === results.length ? 0 : 1);
