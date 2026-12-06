"use strict";

/*
| Plan P6: RUN_MAX_TOKENS. A run whose model requests add up to more input
| plus output tokens than the budget stops with BUDGET_EXCEEDED:
|   - from the usage the endpoint reports;
|   - from an estimate when the endpoint reports none (a local server),
|     for a model with no price.
| 0 (the default) is no budget.
*/

const assert = require("assert");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");

process.env.WORKSPACE_ROOT = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "p6-tokens-")));
process.env.STRUCTURED_AI_DATA_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "p6-tokens-home-"));
process.env.PROCESS_SANDBOX_MODE = "test";
process.env.AGENT_APPROVAL = "auto";
process.env.AGENT_VERBOSE = "0";
process.env.AGENT_PRINT_FINAL = "0";
process.env.MAX_RUN_MS = "60000";
fs.writeFileSync(path.join(process.env.WORKSPACE_ROOT, "a.txt"), "a\n");

const REPO = path.resolve(__dirname, "..", "..");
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

    const runtime = require(path.join(REPO, "agent", "agent.js"));
    let withUsage = true;
    let requests = 0;
    let call = 0;

    /* a model that lists the workspace forever */
    const server = http.createServer((req, res) => {
        let body = "";
        req.on("data", chunk => { body += chunk; });
        req.on("end", () => {
            requests += 1;
            call += 1;
            const message = { role: "assistant", content: null, tool_calls: [{ id: `c${call}`, type: "function", function: { name: "fs_list", arguments: "{\"path\":\".\"}" } }] };
            res.setHeader("content-type", "application/json");
            res.end(JSON.stringify({
                model: "llama-local",
                choices: [{ message, finish_reason: "tool_calls" }],
                ...(withUsage ? { usage: { prompt_tokens: 3000, completion_tokens: 500, total_tokens: 3500 } } : {})
            }));
        });
    });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));

    const s = runtime.settings;
    s.set("AGENT_BASE_URL", `http://127.0.0.1:${server.address().port}/v1`);
    s.set("ENDPOINT_MAIN_MODEL", "llama-local");
    s.set("AGENT_PROFILE", "lite");
    s.set("MODEL_STREAM", false);
    s.set("MAX_ITERATIONS", 40);

    const events = [];
    runtime.events.bus.on("event", event => events.push(event));

    async function stopped(task) {
        try {
            await runtime.runAgent({ task });
        } catch (error) {
            return error;
        }
        assert.fail("the run did not stop");
    }

    await test("the setting exists, defaults to 0 (no budget)", () => {
        assert.equal(s.definitionOf("RUN_MAX_TOKENS").default, 0);
    });

    /* RT-15/R10: a budget-stopped run winds down — the caller gets a final
       action that names the stop reason instead of a thrown error. */
    await test("with usage: the run stops with BUDGET_EXCEEDED at the token budget", async () => {
        s.set("RUN_MAX_TOKENS", 10000);
        requests = 0;
        events.length = 0;
        const action = await runtime.runAgent({ task: "list forever" });
        assert.equal(action.stop_reason, "token_cap");
        assert.equal(action.wind_down, true);
        assert.match(action.response.content, /token budget of 10000 \(RUN_MAX_TOKENS\) was reached: 10500 tokens on 3 model request\(s\) \(9000 input, 1500 output\)/);
        assert.equal(requests, 3, "3 × 3500 tokens crosses 10000");
        const cap = events.filter(event => event.type === "run:cost_cap");
        assert.equal(cap.length, 1);
        assert.equal(cap[0].limit, "tokens");
        assert.equal(cap[0].max_tokens, 10000);
    });

    /* review #10: the wind-down ends the run once, as a budget stop, and the
       answer carries the budget sentence, not the internal error text */
    await test("the wind-down emits one run:end, ok:false with outcome budget", async () => {
        s.set("RUN_MAX_TOKENS", 10000);
        withUsage = true;
        events.length = 0;
        const action = await runtime.runAgent({ task: "list forever again" });
        assert.equal(action.wind_down, true);
        const ends = events.filter(event => event.type === "run:end" || event.type === "run:error");
        assert.equal(ends.length, 1, `terminal events: ${ends.map(event => event.type).join(", ")}`);
        assert.equal(ends[0].type, "run:end");
        assert.equal(ends[0].ok, false);
        assert.equal(ends[0].outcome, "budget");
        assert.equal(ends[0].stop_reason, "token_cap");
        assert.doesNotMatch(action.response.content, /Run cancelled \(|model request —/);
        assert.match(action.response.content, /The token budget of 10000/);
    });

    await test("without usage, an unpriced local model: estimated tokens still stop the run", async () => {
        withUsage = false;
        s.set("RUN_MAX_TOKENS", 9000);
        requests = 0;
        events.length = 0;
        const action = await runtime.runAgent({ task: "list forever, no usage" });
        assert.equal(action.stop_reason, "token_cap");
        assert.match(action.response.content, /token budget of 9000 \(RUN_MAX_TOKENS\) was reached: \d+ tokens .*estimated where the endpoint sent no usage/);
        assert.ok(requests >= 2 && requests <= 10, `${requests} requests`);
        assert.equal(events.filter(event => event.type === "run:cost_cap").length, 1);
    });

    await test("0 is no budget", async () => {
        s.set("RUN_MAX_TOKENS", 0);
        s.set("MAX_ITERATIONS", 4);
        requests = 0;
        const error = await stopped("list four times").catch(failure => failure);
        assert.notEqual(error && error.code, "BUDGET_EXCEEDED");
        assert.ok(requests >= 4, `${requests} requests`);
    });

    server.closeAllConnections?.();
    await new Promise(resolve => server.close(resolve));

    const passed = results.filter(Boolean).length;
    console.log(`\n${passed}/${results.length} passed`);
    process.exit(passed === results.length ? 0 : 1);
}

main().catch(error => {
    console.error(error);
    process.exit(1);
});
