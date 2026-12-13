"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "remediation-invariants-"));
process.env.WORKSPACE_ROOT = scratch;
process.env.STRUCTURED_AI_DATA_HOME = path.join(scratch, "data");
const { planModeRefusal } = require("../../agent/policy/PlanModeGate");
const chat = require("../../agent/dashboard/DirectChat");
const { readBoundedText } = require("../../agent/context/BoundedTextFile");
const { readFileBounded, MAX_READ_BYTES } = require("../../agent/tools/filesystem/BoundedRead");
const jobsFor = require("../../web/server/console/project-jobs");

test.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

test("plan mode grants only recognized inspection and planning capabilities", () => {
    for (const name of ["git_init", "schedule_create", "dashboard_widget_save", "process_resize", "new_tool", "terminal_exec", "mcp_call"]) {
        assert.match(planModeRefusal(name), /plan mode/);
    }
    assert.equal(planModeRefusal("git_status"), null);
    assert.equal(planModeRefusal("git_worktree", { action: "list" }), null);
    assert.match(planModeRefusal("git_worktree", { action: "add" }), /plan mode/);
    assert.equal(planModeRefusal("plan_set"), null);
});

test("only one simultaneous direct-chat turn owns a conversation", async () => {
    const dataHome = path.join(scratch, "chat-data");
    const { id } = await chat.create({ dataHome });
    let answer;
    const gate = new Promise(resolve => { answer = resolve; });
    const deps = { dataHome, callAI: () => gate };
    const first = chat.send(id, { content: "first" }, deps);
    try {
        await assert.rejects(chat.send(id, { content: "second" }, deps), { status: 409 });
    } finally {
        answer({ choices: [{ message: { content: "reply" } }] });
    }
    const completed = await first;
    assert.deepEqual(completed.messages.map(message => message.content), ["first", "reply"]);
});

test("bounded text readers limit input while preserving small regular files", async () => {
    const file = path.join(scratch, "text.txt");
    fs.writeFileSync(file, "alpha");
    const root = fs.realpathSync(scratch);
    assert.deepEqual(readBoundedText(root, path.join(root, "text.txt"), 3), { text: "alp", truncated: true });
    assert.equal((await readFileBounded(file)).buffer.toString(), "alpha");
    fs.truncateSync(file, MAX_READ_BYTES + 1);
    await assert.rejects(readFileBounded(file), /read limit/);
});

test("job status stays scoped and terminal across successive run IDs", () => {
    const jobs = jobsFor({ runtime: { settings: { get: () => path.join(scratch, "jobs-lifecycle") } } });
    const id = jobs.create("a", "queued");
    assert.deepEqual(jobs.get("a", id), { job_id: id, project_id: "a", status: "queued", run_id: null });
    assert.equal(jobs.get("b", id), null);
    jobs.update(id, "running", "first");
    jobs.update(id, "queued");
    jobs.update(id, "running", "second");
    jobs.update(id, "done");
    jobs.update(id, "queued");
    assert.deepEqual(jobs.get("a", id), { job_id: id, project_id: "a", status: "done", run_id: "second" });
});


test("console job recovery keeps terminal status and restored queue IDs without replaying active runs", () => {
    const runtime = { settings: { get: () => path.join(scratch, "jobs-recovery") } };
    const state = {};
    const jobs = jobsFor({ state, runtime });
    assert.equal(jobsFor({ state, runtime }), jobs, "route and runtime share the same registry");
    const finished = jobs.create("a", "queued");
    jobs.update(finished, "running", "finished-run");
    jobs.update(finished, "done");
    const restored = jobs.create("a", "queued");
    const orphan = jobs.create("a", "queued");
    const active = jobs.create("a", "queued");
    jobs.update(active, "running", "interrupted-run");

    const restarted = jobsFor({ state: {}, runtime });
    restarted.finishRecovery(new Set([restored]));
    assert.equal(restarted.get("a", finished).status, "done");
    assert.equal(restarted.get("a", finished).run_id, "finished-run");
    assert.equal(restarted.get("a", restored).status, "queued");
    assert.equal(restarted.get("a", orphan).status, "failed");
    assert.equal(restarted.get("a", active).status, "failed");
    assert.equal(restarted.get("a", active).run_id, "interrupted-run");
});


test("the scheduler keeps a third project queued until one of two occupied slots frees", async () => {
    const settings = require("../../agent/config");
    const { RunScheduler } = require("../../agent/runtime/RunScheduler");
    const old = settings.get("MAX_CONCURRENT_PROJECT_RUNS");
    settings.set("MAX_CONCURRENT_PROJECT_RUNS", 2);
    const scheduler = new RunScheduler();
    let releaseA;
    let releaseB;
    const gateA = new Promise(resolve => { releaseA = resolve; });
    const gateB = new Promise(resolve => { releaseB = resolve; });
    const started = [];
    const first = scheduler.schedule("a", () => { started.push("a"); return gateA; });
    const second = scheduler.schedule("b", () => { started.push("b"); return gateB; });
    let queue;
    const third = scheduler.schedule("c", () => { started.push("c"); return "third"; }, {
        onQueued: value => { queue = value; }, runId: "third-run"
    });
    try {
        await Promise.resolve();
        assert.deepEqual(started, ["a", "b"]);
        assert.equal(queue.run_id, "third-run");
        assert.equal(queue.queue_depth, 1);
        releaseA("first");
        assert.equal(await third, "third");
        assert.deepEqual(started, ["a", "b", "c"]);
    } finally {
        releaseA("first"); releaseB("second");
        await Promise.allSettled([first, second, third]);
        settings.set("MAX_CONCURRENT_PROJECT_RUNS", old);
    }
});


test("valid standalone Git configuration works with an isolated home and checkout", async () => {
    const { runGit } = require("../../agent/tools/git/SafeGit");
    const cwd = fs.mkdtempSync(path.join(scratch, "git-"));
    await runGit(["init", "--quiet"], { cwd });
    fs.writeFileSync(path.join(cwd, "note.txt"), "hello\n");
    assert.match((await runGit(["status", "--porcelain"], { cwd })).stdout, /note\.txt/);
});
