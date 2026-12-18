"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { test } = require("node:test");
const queue = require("../../agent/os/TaskStore");
const { watchQueue } = require("../../agent/os/WorkerDaemon");
const { diagnostic } = require("../../agent/os/Doctor");
const { waitFor } = require("../helpers/wait-for");
const manifest = require("../../docs/agent-os/example-card.json");
const envKey = "AGENT_OS_VALIDATOR_MAX_PARALLEL";
const cli = path.resolve(__dirname, "../../bin/agent-os-catalog.js");

function fixture(value) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agent-os-worker-parallel café-"));
    const before = process.env[envKey];
    if (value === undefined) delete process.env[envKey];
    else process.env[envKey] = value;
    return { root, cleanup() {
        if (before === undefined) delete process.env[envKey];
        else process.env[envKey] = before;
        fs.rmSync(root, { recursive: true, force: true });
    } };
}

async function exercises(value, cap) {
    const { root, cleanup } = fixture(value);
    let handle;
    try {
        assert.equal(diagnostic(root).workerDaemonParallelism, cap);
        const held = queue.enqueue(root, manifest, { holdForReview: true });
        const future = queue.enqueue(root, manifest, { readyAt: Date.now() + 60_000 });
        const eligible = [];
        for (let i = 0; i < 6; i++) eligible.push(queue.enqueue(root, manifest));
        const results = [];
        let checkedRunning, checkedQueued;
        handle = watchQueue(root, { onOutcome(outcome) {
            results.push(outcome);
            const state = queue.read(root).tasks;
            checkedRunning ??= state.filter(row => row.status === "running").length;
            checkedQueued ??= state.filter(row => row.status === "queued" && eligible.includes(row.id)).length;
            handle.stop(); // Stop on the first completed result and drain the other slots.
        } });
        await Promise.race([
            handle.stopped,
            waitFor(() => results.length > 0, { label: "real manifest Worker produces an outcome", timeoutMs: 7000, intervalMs: 15 }).then(() => handle.stopped)
        ]);
        assert.deepEqual(handle.stats(), { parallelism: cap, peakInFlight: cap });
        assert.equal(results.length, cap, "shutdown finishes every claimed slot and starts no new one");
        assert.equal(checkedRunning, cap - 1);
        assert.equal(checkedQueued, eligible.length - cap);
        assert.equal(new Set(results.map(row => row.taskId)).size, cap);
        assert.equal(new Set(results.map(row => row.attemptId)).size, cap);
        assert.ok(results.every(row => row.outcome === "completed" && row.accepted && eligible.includes(row.taskId)));
        const state = queue.read(root).tasks;
        assert.equal(state.filter(row => row.status === "completed" && row.attempt === 1).length, cap);
        assert.equal(state.filter(row => row.status === "queued" && row.attempt === 0).length, eligible.length - cap + 1);
        assert.equal(state.find(row => row.id === held).status, "blocked");
        assert.equal(state.find(row => row.id === future).status, "queued");
        assert.equal(state.find(row => row.id === future).attempt, 0);
    } finally {
        handle?.stop();
        try { if (handle) await handle.stopped; }
        finally { cleanup(); }
    }
}

test("the default daemon runs one real child at a time", { timeout: 10_000 }, () => exercises(undefined, 1));
test("the opt-in daemon fills two slots, leaves due work queued and drains both without touching held work", { timeout: 10_000 }, () => exercises("2", 2));

test("four slots replenish from the bounded queue without duplicate attempts", { timeout: 10_000 }, async () => {
    const { root, cleanup } = fixture("4");
    let handle;
    try {
        const ids = Array.from({ length: 9 }, () => queue.enqueue(root, manifest));
        const results = [];
        handle = watchQueue(root, { onOutcome(outcome) {
            results.push(outcome);
            if (results.length === ids.length) handle.stop();
        } });
        await Promise.race([
            handle.stopped,
            waitFor(() => results.length === ids.length, { label: "all scheduled validation attempts finish", timeoutMs: 7000, intervalMs: 20 }).then(() => handle.stopped)
        ]);
        assert.deepEqual(handle.stats(), { parallelism: 4, peakInFlight: 4 });
        assert.deepEqual(results.map(row => row.taskId).sort(), ids.sort());
        assert.equal(new Set(results.map(row => row.attemptId)).size, ids.length);
        assert.ok(queue.read(root).tasks.every(row => row.status === "completed" && row.attempt === 1));
    } finally {
        handle?.stop();
        try { if (handle) await handle.stopped; }
        finally { cleanup(); }
    }
});

test("invalid deployment parallelism refuses before readiness or any queue mutation", () => {
    const { root, cleanup } = fixture("5");
    try {
        const id = queue.enqueue(root, manifest);
        const before = fs.readFileSync(path.join(root, "tasks.json"));
        assert.equal(diagnostic(root).workerDaemonParallelism, null);
        const run = spawnSync(process.execPath, [cli, root, "worker"], {
            env: { ...process.env, AGENT_ENV_FILE: "none" }, encoding: "utf8", timeout: 5000, windowsHide: true
        });
        assert.ifError(run.error);
        assert.equal(run.status, 1);
        assert.match(run.stderr, /OS_WORKER_INVALID_PARALLELISM/);
        assert.equal(run.stdout, "");
        assert.deepEqual(fs.readFileSync(path.join(root, "tasks.json")), before);
        assert.equal(queue.read(root).tasks.find(row => row.id === id).attempt, 0);
        assert.equal(fs.existsSync(path.join(root, "worker-observation.json")), false);
    } finally { cleanup(); }
});
