"use strict";

/*
| Console behaviour — the link to the server (S2-4 / B4)
|
| Runs inside ui.test.js after health-chip. The connection is its own
| state, apart from the server's health: a drop dims the health chip but
| keeps its last known value, a calm "Reconnecting…" banner shows only
| once the drop has lasted (reconnectBannerMs, 3 s in the product; short
| here), and a blip never shows it. A server that answers the reconnect's
| probe with 429 gets its Retry-After honoured before the next attempt.
*/

const assert = require("assert");
const path = require("path");
const { pathToFileURL } = require("url");
const harness = require("../harness");
const { waitFor } = require("../../helpers/wait-for");

const settle = async (rounds = 8) => {
    for (let index = 0; index < rounds; index++) await new Promise(resolve => setTimeout(resolve, 0));
};


module.exports = async function ConnectionState({ test, console_ }) {

    const load = file => import(pathToFileURL(path.join(harness.PUBLIC_DIR, "app", file)).href);
    const { state } = await load("store.js");
    const health = await load("health-controller.js");
    const stream = await load("stream-controller.js");

    const chip = () => document.getElementById("gatewayHealth");
    const banner = () => document.getElementById("connectionBanner");
    const live = () => console_.streams.filter(item => !item.closed && String(item.url).startsWith("/api/events")).at(-1);
    const healthy = { status: "ok", gateway: { status: "ok", active_runs: 0 }, counts: { ok: 1, degraded: 0, down: 0 }, projects: {} };
    const idle = { status: "idle", turns: 0, messages: [], events: [], approvals: [] };

    await test("S2-4 / B4: a drop keeps the health and dims the chip; the banner shows only once it lasts", async () => {

        state.reconnectBannerMs = 3000;
        const realSetTimeout = global.setTimeout;
        const realClearTimeout = global.clearTimeout;
        let bannerCallback = null;
        let bannerTimer = null;
        global.setTimeout = (fn, ms, ...rest) => {
            const timer = realSetTimeout(fn, ms, ...rest);
            if (ms === state.reconnectBannerMs) {
                bannerCallback = fn;
                bannerTimer = timer;
            }
            return timer;
        };
        console_.reply("/api/health", healthy);
        await health.loadGatewayHealth();
        await settle();
        assert.equal(chip().textContent, "ok");
        assert.ok(banner(), "the banner is in the page");
        assert.equal(banner().hidden, true);

        live().onerror();
        await settle();
        assert.equal(chip().textContent, "ok", "the server's health, not the connection");
        assert.ok(chip().classList.contains("link-down"));
        assert.ok(chip().classList.contains("health-ok"), "its own colour, dimmed: never an orange ok");
        assert.match(chip().title, /reconnecting… Last known health: ok\./);
        assert.equal(banner().hidden, true, "no banner the moment it drops");

        assert.equal(typeof bannerCallback, "function", "the delayed banner timer was scheduled");
        realClearTimeout(bannerTimer);
        bannerCallback();
        await waitFor(() => banner().hidden === false, { label: "the banner after the drop lasted" });
        assert.equal(banner().getAttribute("role"), "status");
        assert.match(banner().textContent, /Reconnecting to the server…/);

        console_.snapshot(idle);
        await settle();
        assert.equal(banner().hidden, true, "back: the banner goes");
        assert.equal(chip().classList.contains("link-down"), false);
        global.setTimeout = realSetTimeout;
    });

    await test("S2-4 / B4: a blip shorter than the delay never shows the banner", async () => {

        state.reconnectBannerMs = 3000;
        const realSetTimeout = global.setTimeout;
        const realClearTimeout = global.clearTimeout;
        let bannerTimer = null;
        global.setTimeout = (fn, ms, ...rest) => {
            const timer = realSetTimeout(fn, ms, ...rest);
            if (ms === state.reconnectBannerMs) bannerTimer = timer;
            return timer;
        };

        live().onerror();
        await settle();
        console_.snapshot(idle);
        if (bannerTimer) realClearTimeout(bannerTimer);
        assert.equal(banner().hidden, true, "no flicker");
        assert.equal(state.reconnectBanner, false);
        global.setTimeout = realSetTimeout;
    });

    await test("S2-4 / B4: a 429 on the reconnect probe: the next attempt waits for its Retry-After", async () => {

        console_.reply("/api/health", { __status: 429, __headers: { "retry-after": "20" }, body: { error: "console API rate limit exceeded" } });

        const realSetTimeout = global.setTimeout;
        const delays = [];
        global.setTimeout = (fn, ms, ...rest) => {
            delays.push(ms);
            return realSetTimeout(fn, ms, ...rest);
        };

        try {
            const dropped = live();
            dropped.readyState = 2;
            dropped.onerror();
            await waitFor(() => delays.some(ms => ms >= 20000), { label: "a reconnect timer of at least Retry-After" });
            assert.ok(delays.includes(20000), `exactly the server's 20 s: the backoff alone is shorter (${delays.join(", ")})`);
            assert.equal(console_.streams.filter(item => !item.closed && String(item.url).startsWith("/api/events")).length, 0, "nothing reconnects before then");
        } finally {
            global.setTimeout = realSetTimeout;
        }

        /* the operator comes back sooner: connecting again drops the pending attempt */
        console_.reply("/api/health", healthy);
        stream.connect();
        console_.snapshot(idle);
        await settle();
        assert.equal(state.reconnecting, false);
        assert.equal(banner().hidden, true);
        state.reconnectBannerMs = undefined;
    });
};
