"use strict";

/*
| M5-4 Logs view logic (no browser needed).
| Level/source/text filters, newest-first order, and the Clear+Undo
| contract: entries up to clearedThrough stay hidden while Undo waits.
*/

const assert = require("assert");
const path = require("path");
const { pathToFileURL } = require("url");
const harness = require("./harness");

const browser = harness.createWindow();
harness.installGlobals(browser);

const results = [];

async function test(name, fn) {
    try {
        await fn();
        results.push({ name, ok: true });
        console.log("  ok   " + name);
    } catch (error) {
        results.push({ name, ok: false, error });
        console.log("  FAIL " + name);
        console.log("       " + error.message);
    }
}

function entry(id, level, source, message) {
    return { id, level, source, message, at: 1700000000000 + id * 1000 };
}

async function main() {
    console.log("logs view");

    const mod = await import(pathToFileURL(path.join(harness.PUBLIC_DIR, "app", "logs-view.js")).href);
    const { createLogsState, visibleEntries, logsSubtitle } = mod;

    const base = () => Object.assign(createLogsState(), {
        entries: [
            entry(1, "debug", "run", "tick"),
            entry(2, "info", "run", "started"),
            entry(3, "warn", "tools", "slow tool"),
            entry(4, "error", "model", "request failed"),
        ],
        summary: { total: 4, counts: { error: 1, warn: 1, info: 1, debug: 1 } },
    });

    await test("minimum level filters and newest comes first", () => {
        const logs = base();
        logs.level = "warn";
        const ids = visibleEntries(logs).map((e) => e.id);
        assert.deepEqual(ids, [4, 3]);
    });

    await test("source filter narrows to one source", () => {
        const logs = base();
        logs.level = "debug";
        logs.source = "tools";
        const ids = visibleEntries(logs).map((e) => e.id);
        assert.deepEqual(ids, [3]);
    });

    await test("text search reads messages", () => {
        const logs = base();
        logs.level = "debug";
        logs.text = "FAILED";
        const ids = visibleEntries(logs).map((e) => e.id);
        assert.deepEqual(ids, [4]);
    });

    await test("Clear hides entries up to clearedThrough until Undo", () => {
        const logs = base();
        logs.level = "debug";
        logs.clearedThrough = 3;
        const ids = visibleEntries(logs).map((e) => e.id);
        assert.deepEqual(ids, [4]);
        logs.clearedThrough = 0;
        assert.equal(visibleEntries(logs).length, 4);
    });

    await test("subtitle counts errors and warnings", () => {
        const text = logsSubtitle(base());
        assert.ok(text.includes("1 error(s)"), "counts errors: " + text);
        assert.ok(text.includes("1 warning(s)"), "counts warnings: " + text);
    });

    const failed = results.filter((r) => !r.ok);
    console.log("\n" + (results.length - failed.length) + "/" + results.length + " passed");
    process.exit(failed.length === 0 ? 0 : 1);
}

main();
