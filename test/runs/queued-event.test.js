"use strict";

/*
|--------------------------------------------------------------------------
| run:queued tells the truth (RT-20, R37)
|--------------------------------------------------------------------------
|
|   - a run that starts at once never announces a wait;
|   - under real contention the run that waits announces it once, and the
|     counters it carries (active, total_active, limit, queue_depth,
|     reason) are the scheduler's own numbers at that moment.
|
| The stub model holds every answer until the test releases it, so the
| contention is real and nothing here waits on a timer.
|--------------------------------------------------------------------------
*/

const assert = require("assert");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");

const WORKSPACE = fs.mkdtempSync(path.join(os.tmpdir(), "queued-event-ws-"));
const ROOT_A = fs.mkdtempSync(path.join(os.tmpdir(), "queued-event-a-"));
const ROOT_B = fs.mkdtempSync(path.join(os.tmpdir(), "queued-event-b-"));
const DATA_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "queued-event-data-"));

process.env.WORKSPACE_ROOT = WORKSPACE;
process.env.STRUCTURED_AI_DATA_HOME = DATA_HOME;
process.env.AGENT_APPROVAL = "auto";
process.env.AGENT_VERBOSE = "0";
process.env.AGENT_PRINT_FINAL = "0";
process.env.MAX_EMPTY_FINAL_NUDGES = "0";
process.env.MODEL_MAX_RETRIES = "0";

const REPO = path.resolve(__dirname, "..", "..");
require(path.join(REPO, "test", "helpers", "test-models")).useTestModels();
const { waitFor } = require(path.join(REPO, "test", "helpers", "wait-for"));
const { removeTempDirs } = require(path.join(REPO, "test", "helpers", "cleanup"));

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

const FINAL = JSON.stringify({
    version: "1.0", action: "final", tool_calls: null, delegations: null,
    response: { type: "text", content: "done" }, data: null, error: null
});

/* every answer waits in `held` until release() */
const held = [];
let holding = true;

function answer(res) {
    if (res.destroyed) return;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: FINAL }, finish_reason: "stop" }] }));
}

function release() {
    holding = false;
    for (const res of held.splice(0)) answer(res);
}

const server = http.createServer((req, res) => {
    req.on("data", () => {});
    req.on("end", () => (holding ? held.push(res) : answer(res)));
});


async function main() {

    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));

    const runtime = require(path.join(REPO, "agent", "agent.js"));
    const s = runtime.settings;
    s.set("AGENT_BASE_URL", `http://127.0.0.1:${server.address().port}/v1`);
    s.set("MODEL_STREAM", false);
    s.set("MAX_CONCURRENT_PROJECT_RUNS", 4);
    s.set("RUN_QUEUE_LIMIT", 4);

    const registry = runtime.projects.registry();
    const prjA = registry.register({ id: "prj-qa", name: "QA", rootPath: ROOT_A });
    const prjB = registry.register({ id: "prj-qb", name: "QB", rootPath: ROOT_B });

    /* each run:queued with the scheduler's own picture at that instant */
    const queued = [];
    runtime.events.bus.on("event", event => {
        if (event.type === "run:queued") {
            queued.push({ event, snapshot: runtime.runScheduler.snapshot() });
        }
    });

    const settle = promises => Promise.all(promises.map(run => run.catch(error => error)));

    function reset({ perProject, workers }) {
        runtime.runScheduler.reset();
        s.set("MAX_RUNS_PER_PROJECT", perProject);
        s.set("MAX_WORKERS_PER_USER", workers);
        queued.length = 0;
        held.length = 0;
        holding = true;
    }

    await test("a lone run emits no run:queued", async () => {
        reset({ perProject: 1, workers: 8 });
        holding = false;
        const result = await runtime.runAgent({ projectId: prjA.id, task: "alone" });
        assert.match(result.response.content, /done/);
        assert.equal(queued.length, 0, JSON.stringify(queued.map(item => item.event)));
    });

    await test("two lone runs in different projects emit no run:queued", async () => {
        reset({ perProject: 1, workers: 8 });
        holding = false;
        await Promise.all([
            runtime.runAgent({ projectId: prjA.id, task: "a alone" }),
            runtime.runAgent({ projectId: prjB.id, task: "b alone" })
        ]);
        assert.equal(queued.length, 0);
    });

    await test("project limit: the waiting runs announce counters that match the scheduler", async () => {
        reset({ perProject: 1, workers: 8 });

        const first = runtime.runAgent({ projectId: prjA.id, task: "holder" });
        await waitFor(() => held.length === 1, { label: "the first run reaching the model" });

        const second = runtime.runAgent({ projectId: prjA.id, task: "second" });
        await waitFor(() => queued.length === 1, { label: "the second run queueing" });
        const third = runtime.runAgent({ projectId: prjA.id, task: "third" });
        await waitFor(() => queued.length === 2, { label: "the third run queueing" });

        const [one, two] = queued;

        for (const { event, snapshot } of queued) {
            assert.equal(event.project_id, prjA.id);
            assert.equal(event.reason, "project limit");
            assert.equal(event.limit, 1, "the per-project limit");
            assert.equal(event.active, snapshot.inflight[prjA.id], "active is the project's real inflight count");
            assert.equal(event.total_active, snapshot.total_inflight, "total_active is the real total");
            assert.equal(event.queue_depth, snapshot.queues[prjA.id], "queue_depth is the real queue length");
        }

        assert.deepEqual([one.event.active, one.event.total_active, one.event.queue_depth], [1, 1, 1]);
        assert.deepEqual([two.event.active, two.event.total_active, two.event.queue_depth], [1, 1, 2]);
        assert.equal(held.length, 1, "only the holder reached the model");

        release();
        const outcomes = await settle([first, second, third]);
        assert.ok(outcomes.every(item => item && item.response), "every run finished");
        assert.equal(queued.length, 2, "a dequeued run does not announce a second wait");
    });

    await test("server-wide limit: a run of another project waits with the workers limit", async () => {
        reset({ perProject: 1, workers: 1 });

        const first = runtime.runAgent({ projectId: prjA.id, task: "holder" });
        await waitFor(() => held.length === 1, { label: "the first run reaching the model" });

        const other = runtime.runAgent({ projectId: prjB.id, task: "other project" });
        await waitFor(() => queued.length === 1, { label: "the other project queueing" });

        const { event, snapshot } = queued[0];
        assert.equal(event.project_id, prjB.id);
        assert.equal(event.reason, "server-wide limit");
        assert.equal(event.limit, 1, "the workers limit, not the per-project one");
        assert.equal(event.active, 0, "nothing of project B is running");
        assert.equal(event.active, snapshot.inflight[prjB.id] || 0);
        assert.equal(event.total_active, 1);
        assert.equal(event.total_active, snapshot.total_inflight);
        assert.equal(event.queue_depth, 1);
        assert.equal(event.queue_depth, snapshot.queues[prjB.id]);

        release();
        const outcomes = await settle([first, other]);
        assert.ok(outcomes.every(item => item && item.response), "both runs finished");
    });

    server.closeAllConnections?.();
    await new Promise(resolve => server.close(resolve));
    await removeTempDirs(runtime, WORKSPACE, ROOT_A, ROOT_B, DATA_HOME);

    const passed = results.filter(Boolean).length;
    console.log(`\n${passed}/${results.length} passed`);
    process.exit(passed === results.length ? 0 : 1);
}

main().catch(error => {
    console.error(error);
    process.exit(1);
});
