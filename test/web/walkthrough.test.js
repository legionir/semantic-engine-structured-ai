"use strict";

/*
|--------------------------------------------------------------------------
| Walkthrough (roadmap P5-03)
|--------------------------------------------------------------------------
|
|   a turn's commands are collected with their exit codes, test runs are
|   recognised and counted, MCP screenshots are counted per tool, each
|   turn keeps its own, and take() hands them over once
|   a turn that ran no command and got no image has no walkthrough
|   a real turn puts the checks on its git report message, in a project
|   and in the console's own (default-project) conversation
*/

const assert = require("assert");
const { EventEmitter } = require("events");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const { removeTempDirs } = require("../helpers/cleanup");

const REPO = path.resolve(__dirname, "..", "..");
const createWalkthrough = require(path.join(REPO, "web", "server", "console", "walkthrough"));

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


async function main() {

    await test("commands, tests and screenshots are collected per turn and handed over once", async () => {

        const bus = new EventEmitter();
        const walk = createWalkthrough(bus);
        const end = (turn_id, name, args, extra = {}) => bus.emit("tool:end", { turn_id, name, arguments: args, success: true, duration_ms: 1200, ...extra });

        end("turn-a", "fs_write", { path: "a.js" });
        end("turn-a", "terminal_exec", { command: "npm run build" }, { exit_code: 0 });
        end("turn-a", "terminal_exec", { command: "npm test -- --watch=false" }, { exit_code: 1 });
        end("turn-a", "terminal_exec", { command: "python -m pytest -q" }, { exit_code: 0 });
        end("turn-a", "process_start", { command: "npm run dev" });
        end("turn-a", "mcp__playwright__browser_take_screenshot", {}, { result: { content: [{ type: "image", data: "x" }, { type: "text", text: "ok" }] } });
        end("turn-b", "terminal_exec", { command: "ls" }, { exit_code: 0 });

        const a = walk.take("turn-a");

        assert.deepStrictEqual(a.commands.map(item => [item.command, item.ok, item.test, item.background]), [
            ["npm run build", true, false, false],
            ["npm test -- --watch=false", false, true, false],
            ["python -m pytest -q", true, true, false],
            ["npm run dev", true, false, true]
        ]);
        assert.deepStrictEqual(a.tests, { passed: 1, failed: 1 });
        assert.deepStrictEqual(a.images, [{ tool: "mcp__playwright__browser_take_screenshot", count: 1 }]);
        assert.strictEqual(a.tools, 6);
        assert.strictEqual(walk.summary(a), "4 commands · tests: 1 passed, 1 failed · 1 screenshot");

        assert.strictEqual(walk.take("turn-a"), null, "handed over once");
        assert.strictEqual(walk.take("turn-b").commands[0].command, "ls", "each turn keeps its own");

        end(undefined, "fs_read", { path: "x" });
        assert.strictEqual(walk.take(null), null, "no command, no image: no walkthrough");
    });

    await test("a turn puts its checks on the git report message, in a project and in the console", async () => {

        const WORKSPACE = fs.mkdtempSync(path.join(os.tmpdir(), "walk-default-"));
        const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "walk-a-"));
        const DATA_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "walk-data-"));

        Object.assign(process.env, {
            WORKSPACE_ROOT: WORKSPACE, STRUCTURED_AI_DATA_HOME: DATA_HOME, AGENT_VERBOSE: "0", AGENT_PRINT_FINAL: "0",
            MAX_EMPTY_FINAL_NUDGES: "0", ENDPOINT_MAIN_MODEL: "test-model", AGENT_APPROVAL: "auto", PROCESS_SANDBOX_MODE: "test"
        });

        const envelope = payload => ({ role: "assistant", content: JSON.stringify({ version: "1.0", delegations: null, data: null, error: null, ...payload }) });
        const model = http.createServer((req, res) => {
            let raw = "";
            req.on("data", chunk => (raw += chunk));
            req.on("end", () => {
                const messages = JSON.parse(raw || "{}").messages || [];
                const ran = messages.some(message => message.role === "tool");
                const message = ran
                    ? envelope({ action: "final", tool_calls: null, response: { type: "text", content: "checked" } })
                    : envelope({ action: "tool_call", response: null, tool_calls: [{ id: "c1", name: "terminal_exec", arguments: { command: "node --test" }, depends_on: [] }] });
                res.setHeader("content-type", "application/json");
                res.end(JSON.stringify({ choices: [{ message }] }));
            });
        });

        await new Promise(resolve => model.listen(0, "127.0.0.1", resolve));
        process.env.AGENT_BASE_URL = `http://127.0.0.1:${model.address().port}/v1`;

        const projects = require(path.join(REPO, "agent", "projects", "index.js"));
        projects.registry().register({ id: "prj-a", name: "A", rootPath: ROOT });

        const runtime = require(path.join(REPO, "agent", "agent.js"));
        const { createServer } = require(path.join(REPO, "web", "server.js"));
        const web = createServer(runtime, { apiRateLimit: 100000 });
        const address = await web.listen(0, "127.0.0.1");
        const base = `http://127.0.0.1:${address.port}`;
        const api = async (method, url, body) => {
            const response = await fetch(`${base}${url}`, { method, headers: { "content-type": "application/json", authorization: `Bearer ${web.token}` }, body: body === undefined ? undefined : JSON.stringify(body) });
            return response.json();
        };

        try {
            await api("POST", "/api/projects/prj-a/tasks", { task: "check it" });

            let report = null;
            const deadline = Date.now() + 20000;
            while (!report && Date.now() < deadline) {
                const state = await api("GET", "/api/state?project=prj-a");
                report = state.status !== "running" ? (state.messages || []).find(message => message.kind === "git-report") : null;
                if (!report) await new Promise(done => setTimeout(done, 100));
            }

            assert.ok(report, "the turn ended with a git report");
            assert.strictEqual(report.walkthrough.commands[0].command, "node --test");
            assert.strictEqual(report.walkthrough.commands[0].test, true);
            assert.match(report.checks, /^1 command · tests: [01] passed, [01] failed$/);

            /* the console's own conversation: its tool calls carry the default project's id */
            await api("POST", "/api/tasks", { task: "check it" });

            let own = null;
            const until = Date.now() + 20000;
            while (!own && Date.now() < until) {
                const state = await api("GET", "/api/state");
                own = state.status !== "running" ? (state.messages || []).find(message => message.kind === "git-report") : null;
                if (!own) await new Promise(done => setTimeout(done, 100));
            }

            assert.ok(own && own.walkthrough, "the console's turn has its checks too");
            assert.strictEqual(own.walkthrough.commands[0].command, "node --test");
        } finally {
            await web.close();
            await new Promise(resolve => model.close(resolve));
            removeTempDirs([WORKSPACE, ROOT, DATA_HOME]);
        }
    });

    const failed = results.filter(ok => !ok).length;

    console.log(`\n${results.length - failed}/${results.length} walkthrough checks passed`);
    process.exit(failed ? 1 : 0);
}


main().catch(error => {
    console.error(error);
    process.exit(1);
});
