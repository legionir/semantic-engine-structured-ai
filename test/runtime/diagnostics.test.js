"use strict";

/*
| RT-23 (R31, R33): the debug log is real and the process warnings are quiet.
|   - at LOG_LEVEL=debug, a model request leaves a debug record and the
|     structured-ai.jsonl file keeps it (masked, redacted);
|   - an experimental warning that fires several times per boot reaches the
|     printer once per process, not once per construction.
| RT-21: the routed leg (every PROVIDERS entry) leaves the same debug record
|   as the direct leg, and a tool call's arguments reach the debug log
|   redacted.
*/

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.WORKSPACE_ROOT = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "diagnostics-ws-")));
process.env.STRUCTURED_AI_DATA_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "diagnostics-home-"));
process.env.AGENT_APPROVAL = "auto";
process.env.AGENT_VERBOSE = "0";
process.env.AGENT_PRINT_FINAL = "0";
process.env.MAX_EMPTY_FINAL_NUDGES = "0";

const REPO = path.resolve(__dirname, "..", "..");
require(path.join(REPO, "test", "helpers", "test-models")).useTestModels();
const ProcessWarnings = require(path.join(REPO, "agent", "runtime", "ProcessWarnings"));
const { LogStore, logs } = require(path.join(REPO, "agent", "runtime", "LogStore"));
const http = require("http");
const { definitionOf } = require(path.join(REPO, "agent", "config", "SettingsSchema"));
const { createEndpointProfiles } = require(path.join(REPO, "agent", "providers", "EndpointProfiles"));
const { createAgentRequestExecutor } = require(path.join(REPO, "agent", "providers", "AgentRequestExecutor"));
const { createRateLimiter } = require(path.join(REPO, "agent", "providers", "RateLimiter"));

const SECRET = "sk-diagnosticsprobe0123456789abcd";

function withDebug(fn) {
    const previous = process.env.LOG_LEVEL;
    process.env.LOG_LEVEL = "debug";
    return Promise.resolve().then(fn).finally(() => {
        if (previous === undefined) delete process.env.LOG_LEVEL;
        else process.env.LOG_LEVEL = previous;
    });
}

/* an executor over PROVIDERS (the routed leg) whose logs are captured */
function routedExecutor(records) {
    const values = {
        MODEL_STREAM: false,
        MAX_REQUEST_RETRIES: 0,
        PROVIDERS: JSON.stringify([{ id: "numes", type: "openai-compatible", baseUrl: "https://numes.example/api/v1", apiKey: "" }]),
        ENDPOINT_MAIN_MODEL: "numes/probe-model"
    };
    const settings = {
        get: key => (Object.prototype.hasOwnProperty.call(values, key) ? values[key] : definitionOf(key).default),
        sourceOf: key => (Object.prototype.hasOwnProperty.call(values, key) ? "override" : "default")
    };
    const profiles = createEndpointProfiles({ settings, schemaAllowed: () => true });
    const body = JSON.stringify({ choices: [{ message: { role: "assistant", content: "done" }, finish_reason: "stop" }] });
    const capture = level => (...args) => records.push(level === "record" ? args : [level, ...args]);
    return createAgentRequestExecutor({
        transport: {
            async request() {
                return { status: 200, headers: { get: () => "application/json" }, header: () => null, text: async () => body, json: async () => JSON.parse(body), body: null };
            }
        },
        settings,
        logs: { record: capture("record"), error: capture("error"), warn: capture("warn") },
        endpointFor: profiles.endpointFor,
        buildAgentRequest: ({ messages, role }) => ({ model: profiles.endpointFor(role, null).model, messages }),
        assertRunActive() {},
        events: { emit() {} },
        createRequestSignal: () => ({ signal: new AbortController().signal, reason: null, release() {} }),
        isRunCancelled: () => false,
        isRetryableStatus: () => false,
        logLine() {},
        limiter: createRateLimiter()
    });
}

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

    await test("RT-21: the routed leg leaves a debug record like the direct leg", async () => {
        const records = [];
        const executor = routedExecutor(records);
        const data = await executor.sendAgentRequest({ messages: [{ role: "user", content: "hi" }], agentDefinition: null, responseFormat: null, role: "MAIN", scope: "main" });
        assert.equal(data.choices[0].message.content, "done");
        const answered = records.find(([level, , message]) => level === "debug" && /AI request answered \(probe-model\) in \d+ ms/.test(message));
        assert.ok(answered, `a debug record for the routed answer: ${JSON.stringify(records)}`);
        assert.equal(answered[1], "ai");
        assert.equal(answered[3].role, "MAIN");
        assert.equal(answered[3].provider_source, "PROVIDERS", "the record names the routed source");
    });

    await test("RT-21: a tool call's arguments reach the debug log, redacted", () => withDebug(async () => {
        const runtime = require(path.join(REPO, "agent", "agent.js"));
        let call = 0;
        const server = http.createServer((req, res) => {
            req.on("data", () => {});
            req.on("end", () => {
                call += 1;
                const message = call === 1
                    ? { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "fs_list", arguments: JSON.stringify({ path: SECRET }) } }] }
                    : { role: "assistant", content: JSON.stringify({ version: "1.0", action: "final", tool_calls: null, delegations: null, response: { type: "text", content: "done" }, data: null, error: null }) };
                res.setHeader("content-type", "application/json");
                res.end(JSON.stringify({ choices: [{ message, finish_reason: call === 1 ? "tool_calls" : "stop" }] }));
            });
        });
        await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
        try {
            runtime.settings.set("AGENT_BASE_URL", `http://127.0.0.1:${server.address().port}/v1`);
            runtime.settings.set("MODEL_STREAM", false);
            runtime.settings.set("MAX_ITERATIONS", 3);
            await runtime.runAgent({ task: "list a folder" }).catch(error => error);
            const entry = logs.list({ level: "debug", source: "tool" })
                .find(item => /Tool c1 -> fs_list/.test(item.message));
            assert.ok(entry, "a debug record for the tool call");
            assert.ok(entry.details && entry.details.arguments && "path" in entry.details.arguments, JSON.stringify(entry.details));
            assert.ok(!JSON.stringify(entry).includes(SECRET), "the secret-shaped argument is masked");
        } finally {
            server.closeAllConnections?.();
            await new Promise(resolve => server.close(resolve));
        }
    }));

    const passed = results.filter(Boolean).length;
    console.log(`\n${passed}/${results.length} passed`);
    process.exit(passed === results.length ? 0 : 1);

}

main().catch(error => {
    console.error(error);
    process.exit(1);
});
