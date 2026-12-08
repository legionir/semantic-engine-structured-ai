"use strict";

/*
| UI-5.3 (B4): the event stream's reconnect schedule. base * 2^n capped,
| with bounded jitter so a server blip does not re-sync every client, and
| never sooner than a 429's Retry-After (S2-4).
*/

const assert = require("assert");
let nextDelay;
let DEFAULTS;
let retryAfterMs;
let reconnectDelay;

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


async function main() {

    ({ nextDelay, DEFAULTS, retryAfterMs, reconnectDelay } = await import(require("url").pathToFileURL(
        require("path").join(__dirname, "..", "..", "web", "public", "app", "backoff.js")
    ).href));

    await test("the sequence doubles and hits the cap", () => {
        const delays = [0, 1, 2, 3, 4, 5, 6].map(attempt => nextDelay(attempt, { random: () => 0 }));
        assert.deepEqual(delays, [1000, 2000, 4000, 8000, 15000, 15000, 15000]);
    });

    await test("the jitter stays inside its bound and never shortens the wait", () => {
        for (let attempt = 0; attempt < 8; attempt++) {
            for (let i = 0; i < 50; i++) {
                const delay = nextDelay(attempt);
                const floor = Math.min(DEFAULTS.cap, DEFAULTS.base * 2 ** attempt);
                assert.ok(delay >= floor && delay <= floor + DEFAULTS.jitter, `${delay} outside [${floor}, ${floor + DEFAULTS.jitter}]`);
            }
        }
    });

    await test("a custom random makes the schedule deterministic", () => {
        assert.equal(nextDelay(2, { random: () => 0.5 }), 4125);
        assert.equal(nextDelay(2, { base: 500, cap: 900, jitter: 0, random: () => 0 }), 900, "the cap wins over the doubling");
    });

    await test("S2-4 / B4: Retry-After is read as seconds or an HTTP date, bounded", () => {
        const now = Date.parse("2026-12-08T10:00:00Z");
        assert.equal(retryAfterMs("12", { now }), 12000);
        assert.equal(retryAfterMs(" 1.5 ", { now }), 1500);
        assert.equal(retryAfterMs("Tue, 08 Dec 2026 10:00:20 GMT", { now }), 20000);
        assert.equal(retryAfterMs("Tue, 08 Dec 2026 09:59:00 GMT", { now }), 0, "a date in the past: no wait");
        assert.equal(retryAfterMs("", { now }), 0);
        assert.equal(retryAfterMs(null, { now }), 0);
        assert.equal(retryAfterMs("soon", { now }), 0, "unreadable: the backoff decides");
        assert.equal(retryAfterMs("86400", { now }), 300000, "never more than five minutes");
    });

    await test("S2-4 / B4: the server's Retry-After wins over a shorter backoff, never a longer one", () => {
        assert.equal(reconnectDelay(0, 20000, { random: () => 0 }), 20000);
        assert.equal(reconnectDelay(3, 2000, { random: () => 0 }), 8000);
        assert.equal(reconnectDelay(1, 0, { random: () => 0 }), 2000);
    });

    const failed = results.filter(item => !item.ok);
    console.log(`\n${results.length - failed.length}/${results.length} passed`);
    process.exit(failed.length === 0 ? 0 : 1);
}


main();
