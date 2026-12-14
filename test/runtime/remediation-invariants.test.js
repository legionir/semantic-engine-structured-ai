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
const { readFileBounded, withTextLines, MAX_READ_BYTES } = require("../../agent/tools/filesystem/BoundedRead");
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

test("a small native project skill is discoverable and a large skill is left out", () => {
    const root = path.join(scratch, "skill-workspace");
    const skillDir = name => path.join(root, ".agent", "skills", name);
    for (const name of ["fixture-short", "fixture-long"]) {
        const dir = skillDir(name);
        fs.mkdirSync(dir, { recursive: true });
        const content = `---\nname: ${name}\ndescription: Benign test skill.\n---\n`;
        fs.writeFileSync(path.join(dir, "SKILL.md"), content + (name.endsWith("long") ? "x".repeat(256 * 1024) : "A small guide."));
    }
    const { loadMarkdownSkills } = require("../../agent/tools/skills/MarkdownSkills");
    assert.deepEqual(loadMarkdownSkills({ workspaceRoot: root }).filter(skill => skill.origin === "project").map(skill => skill.name), ["fixture-short"]);
});

test("bounded line iteration preserves UTF-8, final newlines and binary detection", async () => {
    const file = path.join(scratch, "streamed-lines.txt");
    const line = "x".repeat(16383) + "é";
    fs.writeFileSync(file, `${line}\nsecond\n`);
    await withTextLines(file, 512, async ({ binary, lines }) => {
        assert.equal(binary, false);
        const output = [];
        for await (const line of lines()) output.push(line);
        assert.deepEqual(output, [line, "second", ""]);
    });
    fs.writeFileSync(file, Buffer.from([97, 0, 98]));
    await withTextLines(file, 512, ({ binary }) => assert.equal(binary, true));
});

test("a patch failure does not roll back a later edit made by another writer", async () => {
    const { apply_patch } = require("../../agent/tools/filesystem/PatchTools");
    const AtomicFile = require("../../agent/persistence/AtomicFile");
    const one = path.join(scratch, "patch-first.txt");
    const two = path.join(scratch, "patch-second.txt");
    fs.writeFileSync(one, "original one\n");
    fs.writeFileSync(two, "original two\n");
    const originalWrite = AtomicFile.writeFile;
    AtomicFile.writeFile = (target, ...args) => {
        if (target === two) {
            fs.writeFileSync(one, "saved by another writer\n");
            throw new Error("fixture write failure");
        }
        return originalWrite(target, ...args);
    };
    try {
        await assert.rejects(() => apply_patch({
            paths: ["patch-first.txt", "patch-second.txt"],
            patch: [
                "--- a/patch-first.txt", "+++ b/patch-first.txt", "@@ -1 +1 @@", "-original one", "+first revision",
                "--- a/patch-second.txt", "+++ b/patch-second.txt", "@@ -1 +1 @@", "-original two", "+second revision"
            ].join("\n")
        }), /fixture write failure; rollback skipped for patch-first.txt/);
        assert.equal(fs.readFileSync(one, "utf8"), "saved by another writer\n");
        assert.equal(fs.readFileSync(two, "utf8"), "original two\n");
    } finally {
        AtomicFile.writeFile = originalWrite;
    }
});

test("job status stays scoped and terminal across successive run IDs", async () => {
    const jobs = jobsFor({ runtime: { settings: { get: () => path.join(scratch, "jobs-lifecycle") } } });
    const id = await jobs.create("a", "queued");
    assert.deepEqual(jobs.get("a", id), { job_id: id, project_id: "a", status: "queued", run_id: null });
    assert.equal(jobs.get("b", id), null);
    await jobs.update(id, "running", "first");
    await jobs.update(id, "queued");
    await jobs.update(id, "running", "second");
    await jobs.update(id, "done");
    await jobs.update(id, "queued");
    assert.deepEqual(jobs.get("a", id), { job_id: id, project_id: "a", status: "done", run_id: "second" });
});


test("console job recovery keeps terminal status and restored queue IDs without replaying active runs", async () => {
    const runtime = { settings: { get: () => path.join(scratch, "jobs-recovery") } };
    const state = {};
    const jobs = jobsFor({ state, runtime });
    assert.equal(jobsFor({ state, runtime }), jobs, "route and runtime share the same registry");
    const finished = await jobs.create("a", "queued");
    await jobs.update(finished, "running", "finished-run");
    await jobs.update(finished, "done");
    const restored = await jobs.create("a", "queued");
    const orphan = await jobs.create("a", "queued");
    const active = await jobs.create("a", "queued");
    await jobs.update(active, "running", "interrupted-run");

    const restarted = jobsFor({ state: {}, runtime });
    restarted.finishRecovery(new Set([restored]));
    assert.equal(restarted.get("a", finished).status, "done");
    assert.equal(restarted.get("a", finished).run_id, "finished-run");
    assert.equal(restarted.get("a", restored).status, "queued");
    assert.equal(restarted.get("a", orphan).status, "failed");
    assert.equal(restarted.get("a", active).status, "failed");
    assert.equal(restarted.get("a", active).run_id, "interrupted-run");
});


test("concurrent job admissions are committed in order before they are visible", async t => {
    const root = path.join(scratch, "jobs-ordered");
    const runtime = { settings: { get: () => root } };
    const jobs = jobsFor({ runtime });
    const AtomicFile = require("../../agent/persistence/AtomicFile");
    const write = AtomicFile.writeFileAsync;
    let entered;
    const started = new Promise(resolve => { entered = resolve; });
    let allow;
    const gate = new Promise(resolve => { allow = resolve; });
    const snapshots = [];
    t.mock.method(AtomicFile, "writeFileAsync", async (file, json, options) => {
        const records = JSON.parse(json).records;
        snapshots.push(records);
        assert.equal(options.syncDir, true);
        assert.notEqual(options.fsync, false);
        if (snapshots.length === 1) {
            entered(records[0].job_id);
            await gate;
            throw new Error("fixture admission write failed");
        }
        return write(file, json, options);
    });
    const failed = jobs.create("a", "queued");
    const second = jobs.create("a", "queued");
    const rejectedId = await started;
    assert.equal(jobs.get("a", rejectedId), null);
    assert.equal(snapshots.length, 1);
    allow();
    await assert.rejects(failed, /fixture admission write failed/);
    const admitted = await second;
    await Promise.all([jobs.update(admitted, "running", "run-1"), jobs.update(admitted, "done")]);
    assert.deepEqual(snapshots.map(rows => rows[0].status), ["queued", "queued", "running", "done"]);
    assert.equal(jobsFor({ runtime }).get("a", admitted).run_id, "run-1");
    assert.equal(jobsFor({ runtime }).get("a", rejectedId), null);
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


test("a project cancel targets one active run while its neighbour can still complete", async () => {
    const { Readable } = require("node:stream");
    const { RunManager } = require("../../agent/runtime/RunManager");
    const AgentRunContext = require("../../agent/runtime/AgentRunContext");
    const createRunLifecycle = require("../../agent/host/run-lifecycle");
    const projectRoute = require("../../web/server/routes/project-runs");
    const runManager = new RunManager();
    const first = runManager.createRun({ project: { id: "a", projectId: "a" } });
    const second = runManager.createRun({ project: { id: "b", projectId: "b" } });
    const runtime = { runManager, settings: { get: () => path.join(scratch, "jobs-cancel") } };
    const lifecycle = createRunLifecycle({ runManager, AgentRunContext });
    runtime.cancelRunById = lifecycle.cancelRunById;
    let releaseB;
    const finishB = new Promise(resolve => { releaseB = resolve; });
    first.controller = new AbortController();
    second.controller = new AbortController();
    const workA = runManager.execute(first, () => new Promise((resolve, reject) => {
        first.controller.signal.addEventListener("abort", () => reject(new Error("cancelled A")), { once: true });
    }));
    const rejected = assert.rejects(workA, /cancelled A/);
    const workB = runManager.execute(second, () => finishB);
    let status, body;
    const req = Readable.from([Buffer.from("{}")]);
    req.method = "POST";
    const res = {
        setHeader() {}, writeHead: code => { status = code; },
        end: text => { body = JSON.parse(text); }
    };
    const permissions = [];
    try {
        assert.equal(runManager.activeRuns().length, 2);
        assert.equal(await projectRoute({ runtime, state: {}, conversations: { get: () => null } }, { req, res }, {
            projectId: "a", suffix: "/cancel",
            requireAccess: (...args) => permissions.push(args), requireRecord() {}
        }), true);
        assert.equal(status, 200);
        assert.deepEqual(permissions, [["a", "project:write"]]);
        assert.deepEqual(body.run_ids, [first.runId]);
        await rejected;
        assert.equal(second.controller.signal.aborted, false);
        assert.ok(runManager.activeRuns().includes(second));
        releaseB("completed B");
        assert.equal(await workB, "completed B");
    } finally {
        first.controller.abort();
        releaseB("completed B");
        await Promise.allSettled([rejected, workB]);
    }
});


test("refused Resume leaves the interrupted entry and current transcript unchanged", async () => {
    const createInterruptedRuns = require("../../web/server/console/interrupted-runs");
    const createTaskRunner = require("../../web/server/console/task-runner");
    const session = { id: "resume-fixture", status: "interrupted", messages: [], task: "outline" };
    const state = { status: "idle", session: { id: "current" } };
    const shared = {
        state,
        conversations: {},
        runtime: {
            settings: { get: key => key === "SESSIONS_ENABLED" ? true : path.join(scratch, "jobs-resume") },
            events: { emit() {} },
            sessions: {
                sessionsDirectory: () => scratch,
                listSessions: () => [session],
                loadSession: () => session,
                titleFrom: () => "outline"
            },
            projects: { registry: () => ({ list: () => [] }) }
        },
        updateRefuses: () => true,
        activateSession: () => { throw new Error("must not activate a refused Resume"); }
    };
    Object.assign(shared, createTaskRunner(shared));
    const { interrupted } = createInterruptedRuns(shared);
    await assert.rejects(interrupted.resume(session.id), { status: 503, code: "UPDATING" });
    assert.equal(interrupted.list()[0].id, session.id);
    assert.equal(state.session.id, "current");
});


test("a scheduled delivery claim and its response persist for an authenticated fixture", () => {
    const crypto = require("node:crypto");
    const Store = require("../../agent/schedule/ScheduleStore");
    const job = Store.create({ name: "Fixture", project_id: "a", task: "outline", cron: "0 2 * * *" });
    const secret = Store.setWebhook(job.id, true);
    const body = Buffer.from('{"delivery":"fixture-1"}');
    const signature = `sha256=${crypto.createHmac("sha256", secret).update(body).digest("hex")}`;
    try {
        assert.equal(Store.verifySignature(Store.get(job.id), body, signature), true);
        assert.equal(Store.claimDelivery(job.id, signature), null);
        Store.recordDeliveryResult(job.id, signature, { started: true });
        const stored = JSON.parse(fs.readFileSync(Store.filePath(), "utf8"));
        assert.equal(stored.jobs.find(row => row.id === job.id).webhook.deliveries.length, 1);
        assert.equal(JSON.stringify(stored).includes(signature), false);
        assert.deepEqual(Store.claimDelivery(job.id, signature), { started: true });
    } finally {
        Store.remove(job.id);
    }
});



test("plan-only lifecycle skips hooks and skill command execution", async () => {
    const HookLifecycle = require("../../agent/hooks/HookLifecycle");
    const { runManager } = require("../../agent/runtime/RunManager");
    const { renderCommands } = require("../../agent/tools/skills/MarkdownSkills");
    const lifecycle = new HookLifecycle();
    lifecycle.currentRun = () => runManager.current();
    lifecycle.registry = { enabledHooks() { assert.fail("plan-only mode must not load active hooks"); } };
    const run = runManager.createRun({ task: "make a plan", planMode: true });
    await runManager.execute(run, async () => {
        assert.equal((await lifecycle.runHooks("before_task", {}, {})).skipped, true);
        assert.equal(await renderCommands({ markdown: "Title !`git status`" }), "Title (command not run: plan mode)");
    });
});
