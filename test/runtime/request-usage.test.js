"use strict";

/*
| Tokens of every model request:
|   - request:end carries the input, output and cached tokens of an
|     answered request: the provider's numbers, or an estimate (estimated:
|     true) when the endpoint sent no usage;
|   - the agent:response of that answer carries them too (the console
|     draws them beside the model's name);
|   - a request outside any run (a discussion, a review) is counted too;
|   - each one is a line of the usage log (<data root>/usage/<day>.jsonl),
|     which read() sums by model, agent, source and day, and which
|     USAGE_RETENTION_DAYS bounds.
*/

const assert = require("assert");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");

process.env.WORKSPACE_ROOT = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "usage-ws-")));
process.env.STRUCTURED_AI_DATA_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "usage-home-"));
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
    const DataRoot = require(path.join(REPO, "agent", "persistence", "DataRoot"));
    const Retention = require(path.join(REPO, "agent", "persistence", "Retention"));
    let withUsage = true;
    let zeroUsage = false;
    let withReasoning = false;
    let reasoningContent = "";
    let call = 0;

    /* a model that lists the workspace, with or without usage */
    const server = http.createServer((req, res) => {
        let body = "";
        req.on("data", chunk => { body += chunk; });
        req.on("end", () => {
            call += 1;
            const message = { role: "assistant", content: null, ...(reasoningContent ? { reasoning_content: reasoningContent } : {}), tool_calls: [{ id: `c${call}`, type: "function", function: { name: "fs_list", arguments: "{\"path\":\".\"}" } }] };
            res.setHeader("content-type", "application/json");
            res.end(JSON.stringify({
                model: "llama-local",
                choices: [{ message, finish_reason: "tool_calls" }],
                ...(zeroUsage
                    ? { usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 } }
                    : withUsage ? { usage: { prompt_tokens: 3000, completion_tokens: 500, total_tokens: 3500, prompt_tokens_details: { cached_tokens: 1000 }, ...(withReasoning ? { completion_tokens_details: { reasoning_tokens: 200 } } : {}) } } : {})
            }));
        });
    });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));

    const s = runtime.settings;
    s.set("AGENT_BASE_URL", `http://127.0.0.1:${server.address().port}/v1`);
    s.set("ENDPOINT_MAIN_MODEL", "llama-local");
    s.set("AGENT_PROFILE", "lite");
    s.set("MODEL_STREAM", false);
    s.set("MAX_ITERATIONS", 2);

    const events = [];
    runtime.events.bus.on("event", event => events.push(event));
    const ended = () => events.filter(event => event.type === "request:end" && event.outcome === "answered");
    const root = DataRoot.defaultDataRoot();

    async function run(task) {
        events.length = 0;
        await runtime.runAgent({ task }).catch(error => error);
        await runtime.usage.flush();
    }

    await test("with usage: request:end and agent:response carry the provider's tokens", async () => {
        withUsage = true;
        await run("list the files");
        const end = ended()[0];
        assert.ok(end, "an answered request:end");
        assert.equal(end.prompt_tokens, 3000);
        assert.equal(end.completion_tokens, 500);
        assert.equal(end.cached_tokens, 1000);
        assert.equal(end.estimated, false);
        assert.equal(end.model, "llama-local");
        assert.ok(end.run_id, "inside the run");
        const sections = end.sections;
        assert.ok(sections, "the request is split by section");
        assert.ok(sections.system > 0, JSON.stringify(sections));
        assert.ok(sections.tools > 0, "the tool declarations are their own section");
        assert.ok(sections.user > 0, "the task is its own section");
        const response = events.find(event => event.type === "agent:response");
        assert.deepEqual(
            { prompt: response.usage.prompt_tokens, completion: response.usage.completion_tokens, estimated: response.usage.estimated },
            { prompt: 3000, completion: 500, estimated: false }
        );
        assert.equal(response.usage.sections && response.usage.sections.user, sections.user,
            "the answer's usage carries the same split");
        assert.ok(events.some(event => event.type === "run:cost"), "the run's budget still sees it");
    });

    await test("without usage: the request is estimated, not dropped", async () => {
        withUsage = false;
        await run("list the files again");
        const end = ended()[0];
        assert.ok(end, "an answered request:end");
        assert.equal(end.estimated, true);
        assert.ok(end.prompt_tokens > 0, `${end.prompt_tokens} input tokens estimated`);
        assert.ok(end.completion_tokens > 0, `${end.completion_tokens} output tokens estimated`);
        assert.equal(events.find(event => event.type === "agent:response").usage.estimated, true);
    });

    await test("all-zero usage from the endpoint is estimated, never recorded as 0 tokens", async () => {
        withUsage = true;
        zeroUsage = true;
        await run("list the files, endpoint counts nothing");
        zeroUsage = false;
        const end = ended()[0];
        assert.ok(end, "an answered request:end");
        assert.equal(end.estimated, true, "a zero usage is no usage");
        assert.ok(end.prompt_tokens > 0, `${end.prompt_tokens} input tokens estimated`);
        assert.ok(end.completion_tokens > 0, `${end.completion_tokens} output tokens estimated`);
        const response = events.find(event => event.type === "agent:response");
        assert.ok(response.usage.prompt_tokens > 0, "the execution card gets numbers, not 0 in · 0 out");
        assert.equal(response.usage.estimated, true);
    });

    await test("reasoning_tokens reported by the endpoint ride along end to end (RT-8)", async () => {
        withUsage = true;
        withReasoning = true;
        await run("list the files, endpoint reports reasoning");
        withReasoning = false;
        const end = ended()[0];
        assert.ok(end, "an answered request:end");
        assert.equal(end.reasoning_tokens, 200, "request:end carries the reasoning share");
        assert.equal(end.completion_tokens, 500, "reasoning stays inside completion_tokens");
        const response = events.find(event => event.type === "agent:response");
        assert.equal(response.usage.reasoning_tokens, 200, "agent:response carries it too");
        await runtime.usage.flush();
        const usage = runtime.usage.read({ roots: [root], since: Date.now() - 60 * 60 * 1000 });
        const withTokens = usage.records.filter(record => record.reasoning_tokens !== undefined);
        assert.ok(withTokens.length >= 1, "the usage log keeps the reasoning count");
        assert.equal(usage.totals.reasoning_tokens, withTokens.reduce((sum, record) => sum + record.reasoning_tokens, 0));
    });

    await test("estimated usage counts reasoning_content into the output tokens (RT-17)", async () => {
        const { estimateTokens } = require(path.join(REPO, "agent", "providers", "TokenCounter"));
        withUsage = false;
        await run("list the files, no usage, no reasoning");
        const plain = ended()[0];
        const reasoning = "I should list the workspace before answering. ".repeat(80);
        reasoningContent = reasoning;
        await run("list the files, no usage, with reasoning");
        reasoningContent = "";
        const thought = ended()[0];
        withUsage = true;
        assert.ok(plain && thought, "both requests answered");
        assert.equal(thought.estimated, true, "no usage: estimated");
        const extra = thought.completion_tokens - plain.completion_tokens;
        const expected = estimateTokens(reasoning);
        assert.ok(extra >= expected * 0.8, `reasoning adds ~${expected} estimated output tokens, got +${extra}`);
        assert.equal(thought.reasoning_tokens || 0, 0, "an estimate never claims a reasoning split it was not told");
        const response = events.find(event => event.type === "agent:response");
        assert.equal(response.usage.completion_tokens, thought.completion_tokens, "agent:response carries the same estimate");
    });

    await test("a request outside any run (a discussion, a review) is counted too", async () => {
        withUsage = true;
        events.length = 0;
        await runtime.callAI({
            messages: [{ role: "user", content: "hello" }],
            agentDefinition: { name: "reviewer", temperature: 0 },
            tools: undefined,
            responseFormat: null,
            role: "MAIN",
            scope: "reviewer"
        });
        await runtime.usage.flush();
        const end = ended()[0];
        assert.equal(end.agent, "reviewer");
        assert.equal(end.prompt_tokens, 3000);
        assert.ok(!end.run_id, "no run");
    });

    await test("every request is a line of the usage log; read() sums them", () => {
        const usage = runtime.usage.read({ roots: [root], since: Date.now() - 60 * 60 * 1000 });
        const answered = usage.records;
        assert.ok(answered.length >= 5, `${answered.length} records`);
        assert.ok(answered[0].at >= answered.at(-1).at, "newest first");
        const reviewer = answered.find(record => record.agent === "reviewer");
        assert.ok(reviewer && !reviewer.run_id && reviewer.prompt_tokens === 3000);
        const insideRun = answered.find(record => record.run_id && record.estimated === false);
        assert.ok(insideRun && insideRun.sections && insideRun.sections.tools > 0,
            "the stored line keeps the section split");
        assert.ok(!reviewer.sections || reviewer.sections.tools === undefined,
            "a request without tools keeps no empty tools section");
        assert.ok(answered.some(record => record.estimated), "the estimated ones are kept");
        assert.equal(usage.totals.requests, answered.length);
        assert.equal(usage.totals.prompt_tokens, answered.reduce((sum, record) => sum + record.prompt_tokens, 0));
        assert.equal(usage.by_model[0].model, "llama-local");
        assert.ok(usage.by_source.some(group => group.source === "review"));
        assert.ok(usage.by_source.some(group => group.source === "main agent"));
        assert.equal(usage.by_day.length, 1);
        const line = fs.readFileSync(path.join(root, "usage", `${new Date().toISOString().slice(0, 10)}.jsonl`), "utf8").split("\n")[0];
        assert.ok(!/hello|list the files/.test(line), "no prompt text is kept");
    });

    await test("read(): since, a limit and a cut line", () => {
        const file = path.join(root, "usage", `${new Date().toISOString().slice(0, 10)}.jsonl`);
        fs.appendFileSync(file, "{\"at\": 1, \"prompt_tok");
        const all = runtime.usage.read({ roots: [root, root], since: Date.now() - 60 * 60 * 1000 });
        const one = runtime.usage.read({ roots: [root], since: Date.now() - 60 * 60 * 1000, limit: 1 });
        assert.equal(one.records.length, 1);
        assert.equal(one.truncated, true);
        assert.equal(one.totals.requests, all.totals.requests, "the totals cover every record, not just the page");
        assert.equal(runtime.usage.read({ roots: [root], since: Date.now() + 60000 }).totals.requests, 0);
        /* RT-10/R38: a request that never answered is kept with zero tokens, so the counts match what was really sent */
        const failed = runtime.usage.recordOf({ type: "request:end", outcome: "http 500", at: 1 });
        assert.equal(failed && failed.failed, true, "a failed request is kept as a failed record");
        assert.equal(failed.prompt_tokens, 0, "a failed request has no tokens");
    });

    await test("USAGE_RETENTION_DAYS removes old days of the log", async () => {
        const old = path.join(root, "usage", "2001-01-01.jsonl");
        fs.writeFileSync(old, "{}\n");
        assert.equal(s.definitionOf("USAGE_RETENTION_DAYS").default, 90);
        const report = await Retention.sweepProject({ dataRoot: root });
        assert.deepEqual(report.usage, ["2001-01-01.jsonl"]);
        assert.ok(!fs.existsSync(old));
        assert.ok(runtime.usage.listDays(root).length === 1, "today stays");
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
