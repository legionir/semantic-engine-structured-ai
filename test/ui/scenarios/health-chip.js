"use strict";

/*
| Plan U7: the header's health chip follows /api/health (every 30 s and
| after the event stream reconnects) and opens a summary, not raw JSON.
*/

const assert = require("assert");

const settle = async (rounds = 8) => {
    for (let index = 0; index < rounds; index++) await new Promise(resolve => setTimeout(resolve, 0));
};


module.exports = async function HealthChip({ test, backdrops, console_ }) {

    const chip = () => document.getElementById("gatewayHealth");
    const healthy = { status: "ok", gateway: { status: "ok", memory_bytes: 50 * 1024 * 1024, active_runs: 0 }, counts: { ok: 1, degraded: 0, down: 0 }, projects: { "prj-a": { status: "ok", project_id: "prj-a", last_error: null } } };
    const degraded = { status: "degraded", gateway: { status: "degraded", memory_bytes: 60 * 1024 * 1024, active_runs: 1 }, counts: { ok: 0, degraded: 1, down: 0 }, projects: { "prj-a": { status: "degraded", project_id: "prj-a", last_error: { message: "model timed out" } } } };

    await test("plan U7: the health chip follows /api/health after a reconnect and opens a summary", async () => {

        const { pathToFileURL } = require("url");
        const path = require("path");
        const harness = require("../harness");
        const health = await import(pathToFileURL(path.join(harness.PUBLIC_DIR, "app", "health-controller.js")).href);

        console_.reply("/api/health", healthy);
        await health.loadGatewayHealth();
        await settle();
        assert.equal(chip().textContent, "ok");

        /* the server degrades while the stream is down; the reconnect reads it */
        console_.reply("/api/health", degraded);
        console_.streams.filter(stream => !stream.closed && String(stream.url).startsWith("/api/events")).at(-1).onerror();
        await settle();
        assert.equal(chip().textContent, "ok", "S2-4: the last known health stays while reconnecting");
        assert.ok(chip().classList.contains("link-down"));
        console_.snapshot({ status: "idle", turns: 0, messages: [], events: [], approvals: [] });
        await settle();
        assert.equal(chip().textContent, "degraded", "the chip was read again after the reconnect");
        assert.ok(chip().classList.contains("health-degraded"));

        chip().dispatch("click");
        await settle();
        const modal = backdrops().at(-1);
        assert.ok(modal && modal.querySelector(".health-summary"), "a summary opens instead of the JSON");
        assert.match(modal.textContent, /prj-a\s*degraded/);
        assert.match(modal.textContent, /model timed out/);
        assert.match(modal.textContent, /0 ok · 1 degraded · 0 down/);

        console_.reply("/api/health", healthy);
        [...modal.querySelectorAll("button")].find(button => button.textContent.trim() === "Refresh").dispatch("click");
        await settle();
        assert.match(modal.querySelector(".health-overall").textContent, /ok/, "Refresh reads it again");
        modal.querySelector(".modal-close").dispatch("click");
        await settle();
        assert.equal(chip().textContent, "ok");
    });
};
