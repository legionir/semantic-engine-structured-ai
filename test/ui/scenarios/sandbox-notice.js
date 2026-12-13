"use strict";

/*
| RT-11 / M5-6 / U3: how terminal commands run is said BEFORE a run —
| an amber banner above the composer with no sandbox; in test mode only
| the red header badge (no banner in the chat), a button that opens the
| sandbox settings; and the System modal's Server card with the sandbox
| badge and why the server is degraded.
*/

const assert = require("assert");
const path = require("path");
const { pathToFileURL } = require("url");
const { waitFor } = require("../../helpers/wait-for");


module.exports = async function SandboxNotice({ test, backdrops, console_ }) {

    const harness = require("../harness");
    const health = await import(pathToFileURL(path.join(harness.PUBLIC_DIR, "app", "health-controller.js")).href);
    const { state } = await import(pathToFileURL(path.join(harness.PUBLIC_DIR, "app", "store.js")).href);
    const byId = id => document.getElementById(id);
    const banner = () => byId("sandboxBanner").querySelector(".sandbox-banner");
    const button = (root, text) => [...root.querySelectorAll("button")].find(item => item.textContent.trim() === text);
    const base = { status: "ok", gateway: { status: "ok", active_runs: 0 }, counts: { ok: 1, degraded: 0, down: 0 }, projects: {} };
    const withSandbox = (sandbox, extra = {}) => ({ ...base, sandbox, ...extra });
    const closeAll = async () => {
        for (let i = 0; i < 6 && backdrops().length > 0; i++) {
            backdrops().at(-1).querySelector(".modal-close")?.dispatch("click");
            await waitFor(() => true);
        }
    };

    await test("an isolated sandbox shows no banner and no chip", async () => {
        console_.reply("/api/health", withSandbox({ mode: "bwrap", network: "none", terminal: true, isolated: true }));
        await health.loadGatewayHealth();
        await waitFor(() => byId("sandboxModeChip").hidden === true, { label: "the chip stays hidden" });
        assert.equal(banner(), null);
    });

    await test("no sandbox: an amber banner before any run, with Sandbox settings and Dismiss", async () => {
        console_.reply("/api/health", withSandbox({ mode: "deny", network: "none", terminal: false, isolated: false }));
        await health.loadGatewayHealth();
        await waitFor(() => banner(), { label: "the banner" });
        assert.ok(banner().classList.contains("tone-warn"));
        assert.match(banner().textContent, /Terminal commands are disabled: no OS sandbox is configured/);
        assert.equal(byId("sandboxModeChip").hidden, true, "no red chip outside test mode");

        const original = (await (await fetch("/api/settings")).json()).settings;
        const setting = (key, group, value, extra = {}) => ({ key, group, type: "string", value, source: "default", description: "", ...extra });
        console_.reply("GET /api/settings", { settings: [
            setting("PROCESS_SANDBOX_MODE", "policy", "deny", { type: "enum", values: ["deny", "bwrap", "docker", "podman", "test"] }),
            setting("MAX_RUN_MS", "runtime", "600000")
        ] });
        button(banner(), "Sandbox settings").dispatch("click");
        await waitFor(() => document.querySelector('.settings-modal .setting[data-key="PROCESS_SANDBOX_MODE"]'), { label: "Settings opens with the sandbox setting" });
        const shown = [...document.querySelectorAll(".settings-modal .group")].filter(group => !group.hidden);
        console_.reply("GET /api/settings", { settings: original });
        assert.ok(shown.length > 0, "the sandbox settings are shown");
        assert.ok(shown.every(group => /sandbox/i.test(group.textContent)), `only the sandbox settings (got ${shown.map(group => group.textContent.slice(0, 40)).join(" | ")})`);
        await closeAll();

        button(banner(), "Dismiss").dispatch("click");
        await waitFor(() => banner() === null, { label: "dismissed" });
        assert.equal(state.sandboxNoticeDismissed, "No sandbox");
    });

    await test("test mode: no banner in the chat, only the header's Test mode badge, which opens Sandbox settings", async () => {
        console_.reply("/api/health", withSandbox({ mode: "test", network: "bridge", terminal: true, isolated: false }));
        await health.loadGatewayHealth();
        const chip = byId("sandboxModeChip");
        await waitFor(() => chip.hidden === false, { label: "the header says Test mode" });
        assert.equal(banner(), null, "no test-mode banner or card in the chat");
        assert.equal(byId("sandboxBanner").textContent.trim(), "", "nothing in the banner slot");
        assert.doesNotMatch(document.getElementById("chat").textContent, /without isolation/);
        assert.equal(chip.tagName, "BUTTON", "the badge is a button");
        assert.equal(chip.getAttribute("type"), "button");
        assert.match(chip.getAttribute("aria-label"), /Test mode.*without isolation.*sandbox settings/i);
        assert.equal(chip.textContent.trim(), "Test mode");

        const original = (await (await fetch("/api/settings")).json()).settings;
        const setting = (key, group, value, extra = {}) => ({ key, group, type: "string", value, source: "default", description: "", ...extra });
        console_.reply("GET /api/settings", { settings: [
            setting("PROCESS_SANDBOX_MODE", "policy", "test", { type: "enum", values: ["deny", "bwrap", "docker", "podman", "test"] }),
            setting("MAX_RUN_MS", "runtime", "600000")
        ] });
        chip.dispatch("click");
        await waitFor(() => document.querySelector('.settings-modal .setting[data-key="PROCESS_SANDBOX_MODE"]'), { label: "the badge opens the sandbox settings" });
        const shown = [...document.querySelectorAll(".settings-modal .group")].filter(group => !group.hidden);
        console_.reply("GET /api/settings", { settings: original });
        assert.ok(shown.length > 0 && shown.every(group => /sandbox/i.test(group.textContent)), "only the sandbox settings");
        await closeAll();
    });

    await test("System opens with a Server card: the sandbox badge, the red test warning, and why the server is degraded", async () => {
        console_.reply("/api/health", withSandbox({ mode: "test", network: "bridge", terminal: true, isolated: false }, {
            status: "degraded",
            counts: { ok: 0, degraded: 1, down: 0 },
            projects: { "prj-a": { status: "degraded", project_id: "prj-a", last_error: { message: "model timed out" } } }
        }));
        byId("systemButton").dispatch("click");
        await waitFor(() => document.querySelector("[data-testid=system-health] .system-health-causes"), { label: "the Server card" });
        const card = document.querySelector("[data-testid=system-health]");
        assert.match(card.textContent, /Server: degraded/);
        assert.match(card.textContent, /prj-a degraded: model timed out/);
        const badge = card.querySelector("[data-testid=sandbox-badge]");
        assert.ok(badge.classList.contains("tone-bad"));
        assert.match(badge.textContent, /Sandbox: Test mode — no isolation/);
        assert.ok(card.querySelector(".system-sandbox-warning"), "the red test-mode warning");
        await closeAll();
    });

    await test("the badge and causes are pure", async () => {
        const view = await import(pathToFileURL(path.join(harness.PUBLIC_DIR, "app", "system-health-view.js")).href);
        assert.deepEqual(view.sandboxBadge({ mode: "bwrap", network: "none", terminal: true, isolated: true }), { tone: "ok", text: "bwrap — isolated, network none" });
        assert.deepEqual(view.sandboxBadge({ mode: "deny", terminal: false, isolated: false }), { tone: "warn", text: "deny — terminal commands disabled" });
        assert.equal(view.sandboxBadge(null), null);
        assert.deepEqual(view.degradedCauses({ projects: { a: { status: "ok", project_id: "a" }, b: { status: "down", project_id: "b", last_error: "crashed" } } }),
            [{ id: "b", status: "down", message: "crashed" }]);
    });

    /* leave the server as the later scenarios found it */
    console_.reply("/api/health", withSandbox({ mode: "bwrap", network: "none", terminal: true, isolated: true }));
    await health.loadGatewayHealth();
    state.sandboxNoticeDismissed = null;
};
