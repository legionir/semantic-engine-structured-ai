"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { once } = require("node:events");
const { fork, spawnSync } = require("node:child_process");
const { test } = require("node:test");
const store = require("../../agent/os/TaskStore");
const { activeAttempt } = require("../../agent/os/TaskHistory");
const { read, recordProof, rootFor, submit } = require("./fixtures/isolated-dispatch");

const fixture = path.join(__dirname, "fixtures", "isolated-dispatch.js");
const alpha = "fixture-alpha", beta = "fixture-beta";
const a = "fixture-project-alpha", b = "fixture-project-beta";
const childEnv = process.platform === "win32" ? { SystemRoot: process.env.SystemRoot } : {};

function scratch(t) {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "agent-os-isolated-dispatch-"));
    t.after(() => fs.rmSync(home, { recursive: true, force: true }));
    return home;
}

async function next(child) {
    const ctl = new AbortController();
    const options = { signal: AbortSignal.any([ctl.signal, AbortSignal.timeout(4000)]) };
    try {
        return await Promise.race([
            once(child, "message", options).then(([value]) => value),
            once(child, "exit", options).then(([code]) => { throw new Error(`Fixture exited before a reply: ${code}`); }),
        ]);
    } finally { ctl.abort(); }
}

function heldChild(home, t) {
    const child = fork(fixture, ["hold-proof", home, alpha, a], { env: childEnv, stdio: ["ignore", "ignore", "ignore", "ipc"] });
    const closed = once(child, "exit").then(result => ({ result }), error => ({ error }));
    const stop = async () => {
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
        const outcome = await closed;
        if (outcome.error) throw outcome.error;
    };
    t.after(stop);
    return { child, stop };
}

test("two synthetic projects are isolated while a first attempt stays in flight", { timeout: 8000 }, async t => {
    const home = scratch(t);
    const first = submit(home, alpha, a, "samekey");
    assert.equal(first.status, 202);
    assert.equal(read(home, alpha, a, first.taskId).state, "queued");
    const { child, stop } = heldChild(home, t);
    const held = await next(child);
    assert.deepEqual(held, { stage: "held", taskId: first.taskId, attemptId: held.attemptId });
    assert.match(held.attemptId, /^attempt-/);
    const aState = read(home, alpha, a, first.taskId);
    assert.deepEqual(aState, { status: 200, project: a, taskId: first.taskId, correlationId: first.correlationId,
        state: "running", attempts: [{ attemptId: held.attemptId, outcome: "running" }] });
    const second = submit(home, beta, b, "samekey");
    assert.equal(second.status, 202);
    assert.notEqual(second.taskId, first.taskId);
    assert.notEqual(second.correlationId, first.correlationId);
    assert.equal(read(home, beta, b, second.taskId).state, "queued");
    assert.equal(read(home, alpha, a, first.taskId).state, "running");
    assert.ok(child.connected, "second admission returned before the gated first attempt completed");
    assert.deepEqual(read(home, beta, a, first.taskId), { status: 403 });
    assert.deepEqual(read(home, beta, b, first.taskId), { status: 404 });
    assert.deepEqual(submit(home, beta, a, "denied"), { status: 403 });

    const proofNotice = next(child);
    child.send("record-proof");
    assert.deepEqual(await proofNotice, { stage: "proof-durable" });
    const root = rootFor(home, alpha, a);
    const prior = store.read(root).tasks[0];
    assert.equal(activeAttempt(prior).checkpoint.taskId, first.taskId);
    await stop();
    assert.equal(store.claim(root, { at: 1020, worker: "replacement" }), null);
    const recovered = read(home, alpha, a, first.taskId);
    assert.equal(recovered.state, "completed");
    assert.equal(recovered.correlationId, first.correlationId);
    assert.deepEqual(recovered.attempts, [{ attemptId: held.attemptId, outcome: "recovered" }]);
    assert.equal(store.finish(root, first.taskId, prior.lease.token, true, 1021), false);
    assert.equal(read(home, beta, b, second.taskId).state, "queued");
});

test("commit before lost reply deduplicates; a dead unproven attempt retries under a new fence", { timeout: 8000 }, async t => {
    const home = scratch(t);
    const vanished = spawnSync(process.execPath, [fixture, "lose-ack", home, alpha, a, "lostkey"], { env: childEnv, encoding: "utf8", timeout: 4000 });
    assert.equal(vanished.status, 73, vanished.stderr);
    assert.equal(vanished.stdout, "");
    const root = rootFor(home, alpha, a);
    const [durable] = store.read(root).tasks;
    assert.ok(durable);
    const replay = submit(home, alpha, a, "lostkey");
    assert.deepEqual(replay, { status: 202, project: a, taskId: durable.id, correlationId: durable.requestId });
    assert.deepEqual(submit(home, alpha, a, "lostkey", "changed"), { status: 409 });
    assert.equal(store.read(root).tasks.length, 1);
    const { child, stop } = heldChild(home, t);
    const held = await next(child);
    assert.equal(held.stage, "held");
    assert.equal(held.taskId, replay.taskId);
    const old = store.read(root).tasks[0];
    assert.equal(activeAttempt(old).checkpoint, null);
    await stop();
    assert.equal(store.claim(root, { at: 1020, worker: "replacement" }), null);
    assert.equal(store.claim(root, { at: 1119, worker: "replacement" }), null);
    const second = store.claim(root, { at: 1120, worker: "replacement" });
    assert.equal(second.id, replay.taskId);
    assert.notEqual(second.lease.token, old.lease.token);
    assert.notEqual(activeAttempt(second).id, held.attemptId);
    assert.equal(store.heartbeat(root, replay.taskId, old.lease.token, 1121), false);
    assert.equal(recordProof(root, old, 1121), false);
    assert.equal(recordProof(root, second, 1121), true);
    assert.equal(store.finish(root, replay.taskId, second.lease.token, true, 1122), true);
    const final = read(home, alpha, a, replay.taskId);
    assert.deepEqual(final.attempts, [{ attemptId: held.attemptId, outcome: "interrupted" },
        { attemptId: activeAttempt(second).id, outcome: "completed" }]);
    assert.equal(final.correlationId, replay.correlationId);
    assert.deepEqual(fs.readdirSync(home), [a], "a denied or absent scope never acquired a store");
});
