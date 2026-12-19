"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { once } = require("node:events");
const { fork, spawn, spawnSync } = require("node:child_process");
const { test } = require("node:test");
const { bootApp } = require("../../ci/visual/harness");
const { waitFor } = require("../helpers/wait-for");
const queue = require("../../agent/os/TaskStore");
const { workOnce } = require("../../agent/os/TaskRunner");
const RunLock = require("../../agent/persistence/RunLock");
const manifest = require("../../docs/agent-os/example-card.json");
const cli = path.resolve(__dirname, "../../bin/agent-os-catalog.js");
const childFixture = path.join(__dirname, "fixtures", "worker-transport.js");

async function scratch(run) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agent os standalone worker café-"));
    try { await run(root); }
    finally { fs.rmSync(root, { recursive: true, force: true }); }
}

function injected(scenario, observe, extra = {}) {
    return (entry, args, options) => {
        assert.equal(path.basename(entry), "ManifestWorker.js");
        assert.deepEqual(args, []);
        assert.deepEqual(options.execArgv, ["--max-old-space-size=64", "--max-semi-space-size=4"]);
        assert.ok(Object.keys(options.env).every(key => process.platform === "win32" && key === "SystemRoot"));
        const child = fork(childFixture, [scenario], { ...options, ...extra });
        child.once("close", observe);
        return child;
    };
}

for (const failure of ["disconnect", "mismatch", "duplicate", "deadline", "spawn-error"]) {
    test(`${failure} does not finish a task and releases it only after the child closes`, () => scratch(async root => {
        process.env.AGENT_OS_WORKER_PRIVATE_FIXTURE = "not forwarded";
        try {
            const taskId = queue.enqueue(root, manifest, { retryPolicy: { baseMs: 100 } });
            let closed = false;
            const onClose = () => { closed = true; };
            const extra = failure === "spawn-error" ? { execPath: path.join(root, "not-a-fixture-executable") } : {};
            const start = injected(failure, onClose, extra);
            const observed = await workOnce(root, { start });
            assert.deepEqual(observed, { taskId, accepted: false });
            assert.equal(closed, true);
            const [row] = queue.list(root);
            assert.equal(row.status, "queued");
            assert.equal(row.attempts[0].outcome, "worker-failed");
            assert.equal(row.attempts[0].checkpoint, null);
            await waitFor(() => queue.nextCheck(root) <= Date.now(), { label: "bounded worker retry due" });
            assert.deepEqual(await workOnce(root), { taskId, accepted: true });
            assert.deepEqual(queue.list(root)[0].attempts.map(try_ => try_.outcome), ["worker-failed", "completed"]);
        } finally { delete process.env.AGENT_OS_WORKER_PRIVATE_FIXTURE; }
    }));
}

test("a matching clean child can validate without inheriting the parent's environment", () => scratch(async root => {
    process.env.AGENT_OS_WORKER_PRIVATE_FIXTURE = "not forwarded";
    try {
        const taskId = queue.enqueue(root, manifest);
        let closed = false;
        const start = injected("clean", () => { closed = true; });
        assert.deepEqual(await workOnce(root, { start }), { taskId, accepted: true });
        assert.equal(closed, true);
        assert.equal(queue.list(root)[0].attempts[0].outcome, "completed");
    } finally { delete process.env.AGENT_OS_WORKER_PRIVATE_FIXTURE; }
}));

test("the fixed V8 limits are effective and still allow the maximum static view", () => scratch(async root => {
    const savedOptions = process.env.NODE_OPTIONS;
    const body = "\u{1f642}".repeat(2000);
    assert.equal(Buffer.byteLength(body), 8000);
    const large = { ...manifest, type: "widget", resources: { maxViewBytes: 8000 },
        runtime: { kind: "declarative", entry: "text-widget" },
        view: { kind: "text-widget", body, sourceId: "heap-fixture", section: "Test", order: 0 } };
    process.env.NODE_OPTIONS = "--max-old-space-size=256";
    try {
        const first = queue.enqueue(root, large);
        assert.deepEqual(await workOnce(root, { start: injected("heap-limits", () => {}) }), { taskId: first, accepted: true });
        const second = queue.enqueue(root, { ...large, id: "fixture.maximum-view" });
        assert.deepEqual(await workOnce(root), { taskId: second, accepted: true });
        assert.ok(queue.list(root).every(task => task.attempts.length === 1 && task.status === "completed"));
    } finally {
        if (savedOptions === undefined) delete process.env.NODE_OPTIONS;
        else process.env.NODE_OPTIONS = savedOptions;
    }
}));

test("a revoked lease fences a still-started child and ignores its otherwise valid reply", () => scratch(async root => {
    const taskId = queue.enqueue(root, manifest);
    let closed = false;
    const working = workOnce(root, { start: injected("deadline", () => { closed = true; }) });
    assert.equal(queue.list(root)[0].status, "running");
    assert.equal(queue.control(root, taskId, "pause"), true);
    assert.deepEqual(await working, { taskId, accepted: false });
    assert.equal(closed, true);
    const [row] = queue.list(root);
    assert.equal(row.status, "paused");
    assert.deepEqual(row.attempts.map(attempt => [attempt.outcome, attempt.checkpoint]), [["paused", null]]);
}));

async function withDaemon(root, run, prelude = []) {
    const worker = spawn(process.execPath, [...prelude, cli, root, "worker"], { stdio: ["ignore", "pipe", "pipe"] });
    const closed = once(worker, "close");
    let log = "";
    const output = bytes => { log = (log + bytes).slice(-4096); };
    worker.stdout.on("data", output);
    worker.stderr.on("data", output);
    try {
        await waitFor(() => {
            assert.equal(worker.exitCode, null, log);
            return log.includes('"status":"ready"');
        }, { label: "standalone Worker ready" });
        await run();
    } finally {
        worker.kill("SIGTERM");
        const timeout = setTimeout(() => worker.kill("SIGKILL"), 5000);
        try {
            const [code] = await closed;
            if (process.platform !== "win32") {
                assert.equal(code, 0, log);
                assert.match(log, /"status": "stopped"/);
            }
        } finally { clearTimeout(timeout); }
    }
}

test("the standalone worker stops and restarts independently while Core stays available", () => scratch(async root => {
    const token = "agent-os-worker-lifecycle-console-fixture";
    process.env.AGENT_OS_DECLARATIVE_CATALOG = root;
    const core = await bootApp(token);
    const find = id => queue.list(root).find(task => task.id === id);
    const complete = id => waitFor(() => find(id)?.status === "completed", { label: "standalone validation completed" });
    async function health() {
        const response = await fetch(`${core.base}/api/health`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(5000) });
        assert.equal(response.status, 200);
        assert.equal(typeof (await response.json()).status, "string");
    }
    try {
        const initial = queue.enqueue(root, manifest);
        assert.deepEqual(await workOnce(root, { start: injected("disconnect", () => {}) }), { taskId: initial, accepted: false });
        await health();
        await withDaemon(root, async () => { await complete(initial); await health(); });
        assert.equal(find(initial).attempts.length, 2);
        const afterStop = queue.enqueue(root, manifest);
        await health();
        assert.equal(find(afterStop).status, "queued", "Core does not take over the stopped worker's work");
        await withDaemon(root, async () => { await complete(afterStop); await health(); });
        assert.equal(find(initial).attempts.length, 2, "restart did not replay completed work");
        await health();
    } finally { await core.close(); delete process.env.AGENT_OS_DECLARATIVE_CATALOG; }
}));

// Force the documented fallback before loading the real CLI daemon, without
// changing the installed CLI or allowing any untrusted handler/task type.
const withoutWatcher = ["--require", path.join(__dirname, "fixtures", "worker-fallback-clock.js")];

test("a scheduled validation survives Worker restart without a file watcher", () => scratch(async root => {
    const time = path.join(root, "test-clock");
    const id = queue.enqueue(root, manifest, { at: 100, readyAt: 3000 });
    fs.writeFileSync(time, "100");
    const find = () => queue.list(root)[0];
    await withDaemon(root, async () => {
        assert.equal(find().id, id);
        assert.equal(find().attempt, 0);
    }, withoutWatcher);
    assert.equal(find().attempt, 0);
    fs.writeFileSync(time, "3000");
    await withDaemon(root, async () => {
        await waitFor(() => find().status === "completed", { label: "stored wake survived restart and no file watcher", timeoutMs: 9000 });
    }, withoutWatcher);
    assert.equal(find().attempt, 1);
    assert.ok(find().attempts[0].startedAt >= find().requestedReadyAt);
}));

test("a due wake is not consumed while another writer holds the queue lock", () => scratch(async root => {
    const clock = path.join(root, "test-clock");
    const snapshot = path.join(root, "tasks.json");
    const observation = path.join(root, "worker-observation.json");
    const id = queue.enqueue(root, manifest, { at: 100, readyAt: 1000 });
    const original = fs.readFileSync(snapshot);
    fs.writeFileSync(clock, "1000");
    let release = RunLock.acquire(root, { owner: "fixture-held-queue-writer" });
    try {
        await withDaemon(root, async () => {
            await waitFor(() => fs.existsSync(observation), { label: "daemon evaluated the due queue while locked" });
            assert.deepEqual(fs.readFileSync(snapshot), original);
            assert.equal(queue.nextWake(root).taskId, id);
            assert.equal(queue.nextWake(root).at, 1000);
            release();
            release = null;
            const started = performance.now();
            const timer = setInterval(() => {
                const nextClock = `${clock}.next`;
                fs.writeFileSync(nextClock, String(1500 + Math.floor(performance.now() - started)));
                fs.renameSync(nextClock, clock);
            }, 25);
            try {
                await waitFor(() => queue.list(root)[0].status === "completed", { label: "same wake after lock release" });
            } finally { clearInterval(timer); }
        }, withoutWatcher);
        assert.equal(queue.list(root)[0].id, id);
        assert.equal(queue.list(root)[0].attempts.length, 1);
        assert.equal(queue.nextWake(root).at, null);
    } finally { release?.(); }
}));

for (const [phase, maxAttempts] of [["after-claim", 2], ["after-checkpoint", 1], ["after-claim", 1]]) {
    test(`fresh Worker recovers from a killed controller ${phase} with attempt cap ${maxAttempts}`, () => scratch(async root => {
        const id = queue.enqueue(root, manifest, { at: 100, retryPolicy: { baseMs: 100, maxAttempts } });
        const deadline = 10_100;
        const before = spawn(process.execPath, [path.join(__dirname, "fixtures", "crash-validation-controller.js"), root, phase],
            { stdio: ["ignore", "pipe", "inherit"] });
        const closed = once(before, "close");
        try {
            const [marker] = await once(before.stdout, "data", { signal: AbortSignal.timeout(8000) });
            assert.equal(String(marker).trim(), phase);
            const [row] = queue.list(root);
            assert.equal(row.status, "running");
            assert.equal(row.leaseUntil, deadline);
            assert.equal(Boolean(row.attempts[0].checkpoint), phase === "after-checkpoint");
        } finally {
            before.kill("SIGKILL");
            await closed;
        }
        const at = (time) => {
            fs.writeFileSync(path.join(root, "test-clock"), String(time));
            const run = spawnSync(process.execPath, [...withoutWatcher, cli, root, "work-once"], { encoding: "utf8", timeout: 8000 });
            assert.equal(run.status, 0, run.stderr || String(run.error));
            return JSON.parse(run.stdout);
        };
        assert.equal(at(deadline - 1), null);
        assert.equal(queue.list(root)[0].status, "running");
        assert.equal(at(deadline), null);
        if (phase === "after-claim" && maxAttempts === 1) {
            const [failed] = queue.list(root);
            assert.equal(failed.id, id);
            assert.equal(failed.status, "failed");
            assert.equal(failed.result, "max-attempts");
            assert.deepEqual(failed.attempts.map(attempt => attempt.outcome), ["interrupted"]);
            assert.equal(at(deadline + 1000), null);
            return;
        }
        if (phase === "after-claim") {
            const [retry] = queue.list(root);
            assert.equal(retry.status, "queued");
            assert.equal(retry.result, "interrupted");
            assert.equal(retry.readyAt, deadline + 100);
            assert.equal(at(deadline + 99), null);
            assert.deepEqual(at(deadline + 100), { taskId: id, accepted: true });
        }
        const [entry] = queue.list(root);
        assert.equal(entry.id, id);
        assert.equal(entry.status, "completed");
        assert.deepEqual(entry.attempts.map(attempt => attempt.outcome), phase === "after-claim" ? ["interrupted", "completed"] : ["recovered"]);
        assert.equal(at(deadline + 1000), null);
    }));
}

for (const action of ["pause", "cancel"]) {
    test(`${action} racing a clean reply fences that attempt and reports its own outcome`, () => scratch(async root => {
        const taskId = queue.enqueue(root, manifest);
        let child;
        let reply;
        const start = (_, __, options) => {
            child = fork(childFixture, ["gated-close"], options);
            reply = once(child, "message", { signal: AbortSignal.timeout(3000) });
            return child;
        };
        const working = workOnce(root, { start, includeOutcome: true });
        try {
            await reply;
            const [active] = queue.list(root);
            assert.equal(active.attempts[0].checkpoint, null, "a valid reply before close is not a checkpoint");
            assert.equal(queue.control(root, taskId, action), true);
            assert.equal(await workOnce(root), null);
            const oldAttempt = active.attempts[0].id;
            if (action === "pause") {
                assert.equal(queue.control(root, taskId, "resume"), true);
                const later = await workOnce(root, { includeOutcome: true });
                assert.equal(later.taskStatus, "completed");
                assert.equal(later.outcome, "completed");
                assert.notEqual(later.attemptId, oldAttempt);
            } else assert.equal(queue.control(root, taskId, "resume"), false);
            if (child.connected) child.send("close", () => {});
            const { taskStatus, ...outcome } = await working;
            assert.deepEqual(outcome, { taskId, attemptId: oldAttempt, accepted: false, outcome: action === "cancel" ? "cancelled" : "paused" });
            if (action === "cancel") assert.equal(taskStatus, "cancelled");
            else assert.ok(["paused", "queued", "running", "completed"].includes(taskStatus));
            const [done] = queue.list(root);
            assert.equal(done.status, action === "cancel" ? "cancelled" : "completed");
            assert.equal(done.attempts[0].checkpoint, null);
            assert.equal(queue.control(root, taskId, "pause"), false);
            assert.equal(queue.control(root, taskId, "cancel"), false);
            const cold = spawnSync(process.execPath, [cli, root, "trace", taskId], { encoding: "utf8", timeout: 8000 });
            assert.equal(cold.status, 0, cold.stderr);
            const traced = JSON.parse(cold.stdout);
            assert.equal(traced.controlAudit.dropped, 0);
            const expected = action === "pause" ? ["pause", "resume"] : ["cancel"];
            assert.deepEqual(traced.controlAudit.entries.map(entry => entry.action), expected);
            const [control] = traced.controlAudit.entries;
            assert.equal(control.actor, "local-operator");
            assert.equal(control.capability, "validate-manifest");
            assert.equal(control.attemptId, oldAttempt);
            assert.equal(control.from, "running");
            assert.equal(control.to, action === "pause" ? "paused" : "cancelled");
            assert.equal(control.at, traced.attempts[0].endedAt);
        } finally {
            if (child && child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
            await working;
        }
    }));
}
