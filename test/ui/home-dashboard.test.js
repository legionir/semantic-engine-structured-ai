"use strict";

/*
|--------------------------------------------------------------------------
| Home dashboard: status bar (F1-2)
|--------------------------------------------------------------------------
|
| The status bar names the main model, a degraded server says why, and
| with no main model a "Connect a model" banner links to the LLM
| settings (the console's ?open=llm-settings deep link). A token that may
| not read /api/models/effective sees neither the chip nor the banner.
|--------------------------------------------------------------------------
*/

const path = require("path");
const assert = require("assert");
const { pathToFileURL } = require("url");
const harness = require("./harness");
const { waitFor } = require("../helpers/wait-for");

const browser = harness.createWindow();
harness.installGlobals(browser, { withPage: false });

const results = [];

async function test(name, fn) {
    try {
        await fn();
        results.push(true);
        console.log(`  ok   ${name}`);
    } catch (error) {
        results.push(false);
        console.log(`  FAIL ${name}`);
        console.log(`       ${error.message}`);
        if (process.env.UI_TRACE) console.log(error.stack);
    }
}

const HEALTHY = { status: "ok", gateway: { active_runs: 0 }, counts: { ok: 1, degraded: 0, down: 0 }, projects: {} };
const DEGRADED = {
    status: "degraded",
    gateway: { active_runs: 0 },
    counts: { ok: 0, degraded: 1, down: 1 },
    projects: {
        alpha: { status: "degraded", project_id: "alpha", last_error: "mcp unavailable" },
        beta: { status: "down", project_id: "beta", last_error: { message: "simulated crash" } }
    }
};
const roles = model => ({ roles: [{ role: "MAIN", model }, { role: "L1", model: "other" }] });


async function mount(replies) {

    const { fetch } = harness.createFetch(url => (url in replies ? replies[url] : { values: [] }));
    global.fetch = fetch;

    const element = document.createElement("div");
    document.body.replaceChildren(element);

    const dashboard = await import(pathToFileURL(path.join(harness.PUBLIC_DIR, "home", "dashboard.js")).href);
    await dashboard.mountDashboard(element);
    await waitFor(() => element.querySelector(".home-greeting-ask"), { label: "the dashboard" });

    return { element, dashboard };
}

const chips = element => [...element.querySelectorAll(".home-chip")].map(chip => chip.textContent.replace(/\s+/g, " ").trim());


async function main() {

    console.log("home dashboard status bar (F1-2)");

    await test("a degraded server names its cause; the troubled-most project first", async () => {
        const { dashboard } = await mount({});
        assert.strictEqual(dashboard.degradedReason(HEALTHY), "");
        assert.strictEqual(dashboard.degradedReason(DEGRADED), "beta down: simulated crash (+1 more)");
        assert.strictEqual(dashboard.degradedReason({ projects: { a: { status: "degraded", project_id: "a", last_error: null } } }), "a degraded");
        assert.strictEqual(dashboard.degradedReason(null), "");
    });

    await test("the status bar: health with its cause, and the main model", async () => {
        const { element } = await mount({ "/api/health": DEGRADED, "/api/models/effective": roles("gpt-x-large") });
        const texts = chips(element);
        assert.ok(texts.includes("Server degraded· beta down: simulated crash (+1 more)"), texts.join(" | "));
        const bad = element.querySelector(".home-chip.bad");
        assert.ok(bad, "the degraded chip is marked");
        assert.strictEqual(bad.getAttribute("title"), "beta down: simulated crash (+1 more)", "the full cause is the tooltip");
        const model = element.querySelector(".home-chip-model");
        assert.ok(model, "the main model chip shows");
        assert.strictEqual(model.textContent.trim(), "gpt-x-large");
        assert.strictEqual(model.getAttribute("title"), "Main model: gpt-x-large");
        assert.strictEqual(element.querySelector(".home-banner"), null, "a model is set: no banner");
    });

    await test("no main model: a Connect a model banner that opens the LLM settings", async () => {
        const { element } = await mount({ "/api/health": HEALTHY, "/api/models/effective": roles("") });
        assert.ok(chips(element).includes("Server healthy"));
        assert.strictEqual(element.querySelector(".home-chip-model"), null);
        const banner = element.querySelector(".home-banner");
        assert.ok(banner, "the banner shows");
        assert.strictEqual(banner.getAttribute("role"), "status");
        assert.match(banner.textContent, /No model is connected yet/);
        const link = banner.querySelector("a");
        assert.strictEqual(link.textContent.trim(), "Connect a model");
        assert.strictEqual(link.getAttribute("href"), "/console?open=llm-settings");

        /* the console opens its LLM settings for that link (deep-link.js) */
        const deep = require("fs").readFileSync(path.join(harness.PUBLIC_DIR, "app", "deep-link.js"), "utf8");
        assert.match(deep, /"llm-settings": \(\) => el\("llmSettingsButton"\)\?\.click\(\)/);
        assert.match(require("fs").readFileSync(path.join(harness.PUBLIC_DIR, "index.html"), "utf8"), /id="llmSettingsButton"/);
    });

    await test("a role error is the banner's reason", async () => {
        const { element } = await mount({ "/api/models/effective": { roles: [{ role: "MAIN", model: "", error: "unknown provider \"x\"" }] } });
        assert.match(element.querySelector(".home-banner").textContent, /The main model is not usable: unknown provider "x"/);
    });

    await test("a scoped token (403 on the effective models) shows neither chip nor banner", async () => {
        const { element } = await mount({ "/api/health": HEALTHY, "/api/models/effective": { __status: 403, body: { error: "admin only" } } });
        assert.ok(chips(element).includes("Server healthy"));
        assert.strictEqual(element.querySelector(".home-chip-model"), null);
        assert.strictEqual(element.querySelector(".home-banner"), null);
    });

    const failed = results.filter(ok => !ok).length;
    console.log(`\n${results.length - failed}/${results.length} passed`);
    process.exit(failed === 0 ? 0 : 1);
}


main();
