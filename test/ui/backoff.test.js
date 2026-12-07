"use strict";

/*
| UI-5.3 (B4): the event stream's reconnect schedule. base * 2^n capped,
| with bounded jitter so a server blip does not re-sync every client.
*/

const assert = require("assert");
let nextDelay;
let DEFAULTS;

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

    ({ nextDelay, DEFAULTS } = await import(require("url").pathToFileURL(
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

    const failed = results.filter(item => !item.ok);
    console.log(`\n${results.length - failed.length}/${results.length} passed`);
    process.exit(failed.length === 0 ? 0 : 1);
}


main();
