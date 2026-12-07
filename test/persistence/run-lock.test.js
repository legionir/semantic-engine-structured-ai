"use strict";

/*
|--------------------------------------------------------------------------
| Run lock (plan D2)
|--------------------------------------------------------------------------
|
| A process holds <data root>/run.lock while it runs the agent there. A
| second process (the CLI next to a busy server) stops with "in use by
| pid N"; the lock of a pid that is gone is removed and taken over.
|--------------------------------------------------------------------------
*/

const assert = require("assert");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");

const DATA_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "run-lock-home-"));
process.env.STRUCTURED_AI_DATA_HOME = DATA_HOME;

const REPO = path.resolve(__dirname, "..", "..");
const RunLock = require(path.join(REPO, "agent", "persistence", "RunLock.js"));
const DataRoot = require(path.join(REPO, "agent", "persistence", "DataRoot.js"));
const { testModels } = require("../helpers/test-models");

const tests = [];
const test = (name, fn) => tests.push({ name, fn });
const children = [];


function liveProcess() {

    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
    children.push(child);
    return child;
}


function deadPid() {

    const child = spawn(process.execPath, ["-e", "0"], { stdio: "ignore" });
    return new Promise(resolve => child.on("exit", () => resolve(child.pid)));
}


function writeLock(root, pid, extra = {}) {

    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(path.join(root, "run.lock"), JSON.stringify({ pid, host: os.hostname(), owner: "server", ...extra }));
}


test("a lock held by another live process refuses with its pid", () => {

    const root = fs.mkdtempSync(path.join(os.tmpdir(), "run-lock-"));
    const other = liveProcess();
    writeLock(root, other.pid);

    assert.throws(() => RunLock.acquire(root), error =>
        error.code === "RUN_LOCKED" && error.pid === other.pid && new RegExp(`in use by pid ${other.pid} \\(server\\)`).test(error.message));
    assert.equal(RunLock.read(root).pid, other.pid, "someone else's lock is left alone");
});


test("the lock of a dead pid (or an unreadable one) is removed and taken over", async () => {

    const root = fs.mkdtempSync(path.join(os.tmpdir(), "run-lock-"));
    writeLock(root, await deadPid());

    const release = RunLock.acquire(root, { owner: "cli" });
    assert.equal(RunLock.read(root).pid, process.pid);
    release();
    assert.equal(fs.existsSync(path.join(root, "run.lock")), false);

    fs.writeFileSync(path.join(root, "run.lock"), "{not json");
    RunLock.acquire(root)();
    assert.equal(fs.existsSync(path.join(root, "run.lock")), false);
});


test("one process's runs share the lock; the last one out removes it", () => {

    const root = fs.mkdtempSync(path.join(os.tmpdir(), "run-lock-"));
    const first = RunLock.acquire(root);
    const second = RunLock.acquire(root);

    first();
    first(); /* a second call is a no-op */
    assert.equal(RunLock.read(root).pid, process.pid, "still held by the second run");
    second();
    assert.equal(RunLock.read(root), null);
});


test("a lock from another host is never taken over", () => {

    const root = fs.mkdtempSync(path.join(os.tmpdir(), "run-lock-"));
    writeLock(root, 999999, { host: "elsewhere.invalid" });

    assert.throws(() => RunLock.acquire(root), /in use by pid 999999/);
});


function stub() {

    return new Promise(resolve => {
        const state = { requests: 0 };
        const server = http.createServer((req, res) => {
            req.resume();
            req.on("end", () => {
                state.requests++;
                res.setHeader("content-type", "application/json");
                res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: JSON.stringify({
                    version: "1.0", action: "final", tool_calls: null, delegations: null, data: null, error: null,
                    response: { type: "text", content: "done" }
                }) } }] }));
            });
        });
        server.listen(0, "127.0.0.1", () => resolve({ state, port: server.address().port, close: () => new Promise(done => server.close(done)) }));
    });
}


function cli(workspace, port) {

    return new Promise(resolve => {
        const child = spawn(process.execPath, [path.join(REPO, "bin", "agent.js"), "--workspace", workspace, "--quiet", "say done"], {
            cwd: REPO,
            env: { ...process.env, ...testModels(), STRUCTURED_AI_DATA_HOME: DATA_HOME, MAX_EMPTY_FINAL_NUDGES: "0", AGENT_BASE_URL: `http://127.0.0.1:${port}/v1` },
            stdio: ["ignore", "pipe", "pipe"]
        });
        let stderr = "";
        child.stderr.on("data", chunk => { stderr += chunk; });
        child.stdout.resume();
        child.on("exit", code => resolve({ code, stderr }));
    });
}


test("the CLI on a project another process is running exits with \"in use by pid N\"; after that process is gone it runs", async () => {

    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "run-lock-ws-"));
    const root = DataRoot.defaultDataRootFor(workspace);
    const server = liveProcess();
    writeLock(root, server.pid);
    const endpoint = await stub();

    try {
        const blocked = await cli(workspace, endpoint.port);
        assert.equal(blocked.code, 1, blocked.stderr);
        assert.match(blocked.stderr, new RegExp(`in use by pid ${server.pid}`));
        assert.equal(endpoint.state.requests, 0, "the model is never called");

        server.kill();
        await new Promise(resolve => server.on("exit", resolve));

        const ran = await cli(workspace, endpoint.port);
        assert.equal(ran.code, 0, ran.stderr);
        assert.ok(endpoint.state.requests >= 1);
        assert.equal(fs.existsSync(path.join(root, "run.lock")), false, "the lock is gone after the run");
    } finally {
        await endpoint.close();
        fs.rmSync(workspace, { recursive: true, force: true });
    }
});


(async () => {
    let failed = 0;
    for (const { name, fn } of tests) {
        try {
            await fn();
            console.log(`  ok   ${name}`);
        } catch (error) {
            failed++;
            console.log(`  FAIL ${name}\n       ${error.stack}`);
        }
    }
    for (const child of children) child.kill();
    fs.rmSync(DATA_HOME, { recursive: true, force: true });
    console.log(`\n${tests.length - failed}/${tests.length} passed`);
    process.exit(failed ? 1 : 0);
})();
