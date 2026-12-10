"use strict";

/*--------------------------------------------------------------------------
| Q7-1 / Q7-4: the route contrast and 200%-text gates (ci/visual) run in
| Chrome on CI; this pins what they cover and how they report, without a
| browser.
|--------------------------------------------------------------------------*/

const assert = require("assert");
const fs = require("fs");
const path = require("path");

const REPO = path.resolve(__dirname, "..", "..");
const harness = require(path.join(REPO, "ci", "visual", "harness.js"));
const routes = require(path.join(REPO, "ci", "visual", "contrast-routes.js"));
const zoom = require(path.join(REPO, "ci", "visual", "zoom-check.js"));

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

const screens = harness.screens("t0k");
const consoleHtml = fs.readFileSync(path.join(REPO, "web", "public", "index.html"), "utf8");
const homeHtml = fs.readFileSync(path.join(REPO, "web", "public", "home.html"), "utf8");

test("the gates cover every screen of the plan (32+ routes), each named once", () => {
    assert.ok(screens.length >= 32, `${screens.length} screens`);
    assert.equal(new Set(screens.map(s => s.name)).size, screens.length);
    for (const name of ["home-dashboard", "home-chat", "home-projects", "console-login", "console-chat", "console-wide"]) {
        assert.ok(screens.some(s => s.name === name), name);
    }
});

test("every screen's button exists in the console page", () => {
    const missing = screens.filter(s => s.click && !consoleHtml.includes(`id="${s.click}"`)).map(s => s.click);
    assert.deepEqual(missing, []);
});

test("every console dialog button is covered (a new dialog joins the gate)", () => {
    const skip = new Set(["attachFilesButton", "clearButton", "composerPaletteButton", "consoleLoginButton", "correctButton", "logoutButton", "runButton", "themeButton"]);
    const ids = [...consoleHtml.matchAll(/id="([A-Za-z]+Button)"/g)].map(m => m[1]).filter(id => !skip.has(id));
    const covered = new Set(screens.map(s => s.click));
    assert.deepEqual(ids.filter(id => !covered.has(id)), [], "add the dialog to CONSOLE_DIALOGS in ci/visual/harness.js, or to this skip list with a reason");
});

test("every Home tab is covered", () => {
    const tabs = [...new Set([...homeHtml.matchAll(/data-tab="([a-z]+)"/g)].map(m => m[1]))];
    for (const tab of tabs) {
        const name = tab === "home" ? "home-dashboard" : `home-${tab}`;
        assert.ok(screens.some(s => s.name === name), name);
    }
});

test("the sign-in screen opens signed out; the others carry the token", () => {
    for (const s of screens) {
        if (s.signedOut) assert.ok(!s.url.includes("token="), s.name);
        else assert.ok(s.url.includes("token=t0k"), s.name);
    }
});

test("the HTML report escapes page markup and lists every check", () => {
    const report = {
        generated: "2026-01-01T00:00:00Z",
        failures: 2,
        results: [
            { screen: "console-x", theme: "dark", opened: true, text: [{ target: "#a", html: "<b onclick=\"x\">t</b>", fg: "#ffffff", bg: "#777777", ratio: 4.48, bar: 4.5 }], ui: [] },
            { screen: "home-y", theme: "light", opened: false, text: [], ui: [{ target: "input", html: "<input>", border: "#dddddd", fill: "#ffffff", behind: "#ffffff", ratio: 1.3, bar: 3 }] }
        ]
    };
    const out = routes.html(report);
    assert.ok(!out.includes("<b onclick"), "markup is escaped");
    assert.ok(out.includes("&lt;b onclick=&quot;x&quot;&gt;"));
    assert.ok(out.includes("4.48:1 / 4.5:1") && out.includes("1.3:1 / 3:1"));
    assert.ok(out.includes("did not open"));
    assert.ok(out.includes("2 failures"));
});

test("the in-page checks are self-contained functions (serialised into Chrome)", () => {
    for (const fn of [routes.uiBoundaries, zoom.scaleText, zoom.layoutFindings]) {
        assert.equal(typeof fn, "function");
        assert.ok(!/\brequire\(|\bharness\./.test(fn.toString()), `${fn.name} must not reach Node scope`);
    }
});

const passed = results.filter(Boolean).length;
console.log(`\n${passed}/${results.length} passed`);
process.exit(passed === results.length ? 0 : 1);
