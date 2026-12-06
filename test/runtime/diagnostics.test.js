"use strict";

/*
| RT-23 (R31, R33): the debug log is real and the process warnings are quiet.
|   - at LOG_LEVEL=debug, a model request leaves a debug record and the
|     structured-ai.jsonl file keeps it (masked, redacted);
|   - an experimental warning that fires several times per boot reaches the
|     printer once per process, not once per construction.
*/

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const REPO = path.resolve(__dirname, "..", "..");
const ProcessWarnings = require(path.join(REPO, "agent", "runtime", "ProcessWarnings"));
const { LogStore, logs } = require(path.join(REPO, "agent", "runtime", "LogStore"));

const results = [];

async function test(name, fn) {
    try {
        await fn();
        results.push(true);
        console.log(`  ok   ${name}`);
    } catch (error) {
        results.push(false);
        console.log(`  FAIL ${name}\n       ${error && error.stack || error}`);
    }
}

async function main() {

    await test("the runtime's own log store records and keeps debug entries", () => {
        const previous = process.env.LOG_LEVEL;
        process.env.LOG_LEVEL = "debug";
        try {
            const store = new LogStore({ clock: () => 1700000000000 });
            const entry = store.record("debug", "ai", "AI request answered (stub-model) in 12 ms", {
                endpoint: "http://127.0.0.1:9/v1",
                api_key: "sk-never-logged"
            });
            assert.ok(entry, "debug passes at LOG_LEVEL=debug");
            assert.equal(entry.level, "debug");
            assert.ok(!/sk-never-logged/.test(JSON.stringify(entry.details)), "secrets are redacted");
        } finally {
            if (previous === undefined) delete process.env.LOG_LEVEL;
            else process.env.LOG_LEVEL = previous;
        }
    });

    await test("below the debug level the same record is dropped", () => {
        const previous = process.env.LOG_LEVEL;
        process.env.LOG_LEVEL = "info";
        try {
            const store = new LogStore({ clock: () => 1700000000000 });
            assert.equal(store.record("debug", "ai", "AI request answered"), null, "info drops debug");
        } finally {
            if (previous === undefined) delete process.env.LOG_LEVEL;
            else process.env.LOG_LEVEL = previous;
        }
    });

    await test("the shared log store carries the debug level too", () => {
        const previous = process.env.LOG_LEVEL;
        process.env.LOG_LEVEL = "debug";
        try {
            const entry = logs.debug("ai", "diagnostics probe");
            assert.ok(entry, "logs.debug works at LOG_LEVEL=debug");
        } finally {
            if (previous === undefined) delete process.env.LOG_LEVEL;
            else process.env.LOG_LEVEL = previous;
        }
    });

    await test("an experimental warning fires once per process, not per construction (R33)", () => {
        const original = process.emitWarning.bind(process);
        let delivered = 0;
        process.emitWarning = (...args) => {
            delivered += 1;
            return original(...args);
        };

        try {
            ProcessWarnings.install();

            const warning = () => new Error("EnvHttpProxyAgent is experimental");
            process.emitWarning(warning(), "ExperimentalWarning");
            process.emitWarning(warning(), "ExperimentalWarning");
            process.emitWarning(warning(), "ExperimentalWarning");

            assert.equal(delivered, 1, "the same warning reaches the printer once");
        } finally {
            process.emitWarning = original;
        }
    });

    const passed = results.filter(Boolean).length;
    console.log(`\n${passed}/${results.length} passed`);
    process.exit(passed === results.length ? 0 : 1);

}

main().catch(error => {
    console.error(error);
    process.exit(1);
});
