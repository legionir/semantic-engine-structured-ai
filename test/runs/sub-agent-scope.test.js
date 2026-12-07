"use strict";

/*
|--------------------------------------------------------------------------
| One scope per sub-agent instance
|--------------------------------------------------------------------------
|
| Two delegations to the same agent used to share "<name>#<depth>", and the
| console (keyed by turn | scope | iteration) merged them: interleaved
| thinking under one title and every execution block drawn twice.
|
|   two parallel delegations to one agent get implementation#1 and
|   implementation#1.2, and each one's events carry its own scope
|   delegation:start names each scope before the children start
|   every delegation ends exactly once, also one that failed and one
|   skipped because its dependency failed (the console counts them)
|   the "#<depth>" readers still parse the new form (role by depth, agent
|   name for MCP rules); a new turn starts again at "<name>#<depth>"
*/

const assert = require("assert");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const { removeTempDirs } = require("../helpers/cleanup");

const WORKSPACE = fs.mkdtempSync(path.join(os.tmpdir(), "sub-scope-"));
const DATA_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "sub-scope-data-"));

Object.assign(process.env, {
    WORKSPACE_ROOT: WORKSPACE, STRUCTURED_AI_DATA_HOME: DATA_HOME, AGENT_VERBOSE: "0", AGENT_PRINT_FINAL: "0",
    MAX_EMPTY_FINAL_NUDGES: "0", ENDPOINT_MAIN_MODEL: "test-model", ENDPOINT_L1_MODEL: "test-model", AGENT_APPROVAL: "auto", PROCESS_SANDBOX_MODE: "test", RUN_SNAPSHOTS: "false"
});

fs.writeFileSync(path.join(WORKSPACE, "a.txt"), "a");
fs.writeFileSync(path.join(WORKSPACE, "b.txt"), "b");

const REPO = path.resolve(__dirname, "..", "..");
const AgentScope = require(path.join(REPO, "agent", "runtime", "AgentScope"));
const results = [];


async function test(name, fn) {

    try {
        await fn();
        results.push(true);
        console.log(`  ok   ${name}`);
    } catch (error) {
        results.push(false);
        console.log(`  FAIL ${name}`);
        console.log(`       ${error && error.stack || error}`);
    }
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const envelope = payload => ({ role: "assistant", content: JSON.stringify({ version: "1.0", tool_calls: null, data: null, error: null, delegations: null, response: null, ...payload }) });

/* main delegates ALPHA and BETA to "implementation" at once; each reads its file three times, at its own pace */
const model = http.createServer((req, res) => {

    let raw = "";

    req.on("data", chunk => (raw += chunk));
    req.on("end", async () => {
        const messages = JSON.parse(raw || "{}").messages || [];
        const all = messages.map(message => String(message.content)).join("\n");
        const which = all.includes("TASK-ALPHA") && all.includes("TASK-BETA") ? null : all.includes("TASK-ALPHA") ? "ALPHA" : all.includes("TASK-BETA") ? "BETA" : null;
        const done = messages.filter(message => /tool_results|"tool_call_id"/.test(String(message.content)) || message.role === "tool").length;
        let message;

        if (all.includes("TASK-FAIL") && !all.includes("TASK-AFTER")) {
            res.statusCode = 400;
            return res.end(JSON.stringify({ error: { message: "bad request from the stub" } }));
        }

        if (all.includes("sub_agent_results")) {
            message = envelope({ action: "final", response: { type: "text", content: "both done" } });
        } else if (which) {
            await sleep(which === "ALPHA" ? 30 : 90);
            message = done >= 3
                ? envelope({ action: "final", response: { type: "text", content: `${which} done` } })
                : envelope({ action: "tool_call", tool_calls: [{ id: `${which}-${done}`, name: "fs_read", arguments: { path: which === "ALPHA" ? "a.txt" : "b.txt" } }] });
        } else if (all.includes("fail case")) {
            message = envelope({ action: "delegate", delegations: [
                { id: "f1", agent: "implementation", persona: null, skills: null, tools: null, task: "TASK-FAIL", depends_on: [] },
                { id: "f2", agent: "testing", persona: null, skills: null, tools: null, task: "TASK-AFTER", depends_on: ["f1"] }
            ] });
        } else {
            message = envelope({ action: "delegate", delegations: [
                { id: "d1", agent: "implementation", persona: null, skills: null, tools: null, task: "TASK-ALPHA read a.txt", depends_on: [] },
                { id: "d2", agent: "implementation", persona: null, skills: null, tools: null, task: "TASK-BETA read b.txt", depends_on: [] }
            ] });
        }

        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ choices: [{ message, finish_reason: "stop" }] }));
    });
});


async function main() {

    await new Promise(resolve => model.listen(0, "127.0.0.1", resolve));
    process.env.AGENT_BASE_URL = `http://127.0.0.1:${model.address().port}/v1`;

    const runtime = require(path.join(REPO, "agent", "agent.js"));
    const events = require(path.join(REPO, "agent", "events"));
    const seen = [];

    events.bus.on("event", event => seen.push(event));

    await test("two parallel delegations to one agent get their own scopes, and their events say which", async () => {

        const action = await runtime.runAgent({ task: "do both" });
        assert.equal(action.error, null);

        const started = seen.filter(event => event.type === "agent:start");
        const scopeOf = task => started.find(event => String(event.task).includes(task)).scope;
        assert.deepStrictEqual([scopeOf("TASK-ALPHA"), scopeOf("TASK-BETA")], ["implementation#1", "implementation#1.2"]);

        const delegation = seen.find(event => event.type === "delegation:start");
        assert.deepStrictEqual(delegation.delegations.map(item => item.scope), ["implementation#1", "implementation#1.2"], "named before the children start");

        /* each tool call is attributed to the child that made it */
        for (const [task, file] of [["TASK-ALPHA", "a.txt"], ["TASK-BETA", "b.txt"]]) {
            const calls = seen.filter(event => event.type === "tool:start" && event.scope === scopeOf(task));
            assert.equal(calls.length, 3, `${task}: three reads`);
            assert.deepStrictEqual([...new Set(calls.map(event => event.arguments?.path ?? JSON.parse(event.arguments_preview || "{}").path))], [file]);
            assert.deepStrictEqual(calls.map(event => event.iteration), [1, 2, 3], `${task}: its own iterations`);
        }
    });

    await test("every delegation ends exactly once: done, failed, or skipped for a failed dependency", async () => {

        const ends = () => seen.filter(event => event.type === "delegation:end");
        assert.deepStrictEqual(ends().map(event => [event.id, event.success]), [["d1", true], ["d2", true]]);
        assert.ok(ends().every(event => event.parent === "main_agent" && event.parent_scope === "main_agent" && event.depth === 1 && event.scope === "main_agent" && event.iteration === 1), "in the parent's step");

        seen.length = 0;
        await runtime.runAgent({ task: "fail case" }).catch(() => null);

        /* Node 20 has no Object.groupBy */
        const byId = {};
        for (const event of ends()) (byId[event.id] ||= []).push(event);
        assert.deepStrictEqual(Object.keys(byId).sort(), ["f1", "f2"]);
        assert.ok(Object.values(byId).every(list => list.length === 1), "one end each");
        assert.equal(byId.f1[0].success, false);
        assert.equal(byId.f2[0].success, false);
        assert.equal(byId.f2[0].skipped, true);
        assert.match(byId.f2[0].error, /dependency "f1" did not succeed/);
    });

    await test("the #<depth> readers parse both forms; a new turn starts again at <name>#<depth>", async () => {

        /* used for the endpoint role by depth (ContextManager) and the agent name of MCP rules */
        assert.deepStrictEqual(["implementation#1.2", "testing#2", "main_agent"].map(AgentScope.depthOf), [1, 2, null]);
        assert.deepStrictEqual(["implementation#1.2", "testing#2", "main_agent"].map(AgentScope.nameOf), ["implementation", "testing", "main_agent"]);

        const run = { turnId: "t1" };
        assert.deepStrictEqual([AgentScope.claim(run, "a", 1), AgentScope.claim(run, "a", 1), AgentScope.claim(run, "b", 1), AgentScope.claim(run, "a", 2)], ["a#1", "a#1.2", "b#1", "a#2"]);
        run.turnId = "t2";
        assert.equal(AgentScope.claim(run, "a", 1), "a#1", "counted per turn");
        assert.equal(AgentScope.claim(null, "a", 1), "a#1");

        const item = {};
        assert.equal(AgentScope.of(item), null);
        AgentScope.assign(item, "a#1.3");
        assert.equal(AgentScope.of(item), "a#1.3");
    });

    model.close();
    await removeTempDirs(runtime, WORKSPACE, DATA_HOME);

    const failed = results.filter(ok => !ok).length;

    console.log(`\n${results.length - failed}/${results.length} passed`);
    process.exit(failed ? 1 : 0);
}


main().catch(error => {
    console.error(error);
    process.exit(1);
});
