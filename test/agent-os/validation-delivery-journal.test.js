"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { randomUUID } = require("node:crypto");
const { spawnSync } = require("node:child_process");
const { test } = require("node:test");
const delivery = require("../../agent/os/ValidationDeliveryJournal");
const queue = require("../../agent/os/TaskStore");
const backup = require("../../agent/os/Backup");
const { digestManifest } = require("../../agent/os/TaskHistory");
const original = require("../../docs/agent-os/example-manifest.json");

const runId = "run-2026-08-08T10-11-12-013Z";
const projectId = "validation-fixture";
const manifest = { ...original, scope: { kind: "project", id: projectId } };
const requestId = `pvalrun1.${"a".repeat(64)}`;
const conflict = { code: "OS_VALIDATION_DELIVERY_CONFLICT" };
const storeError = { code: "OS_VALIDATION_DELIVERY_STORE" };
const filename = "validation-delivery.v1.json";

function fixture(t, withView = true) {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "validation-delivery-")));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const taskId = queue.enqueue(root, manifest, { requestId, runId, at: 100 });
    const row = queue.claim(root, { at: 110, worker: "fixture" });
    assert.equal(row.id, taskId);
    assert.equal(queue.checkpoint(root, taskId, row.lease.token, { attemptId: row.attempts[0].id, digest: digestManifest(manifest) }, 120), true);
    assert.equal(queue.finish(root, taskId, row.lease.token, true, 130), true);
    const target = { projectId, taskId, runId, eventId: queue.read(root).tasks[0].validationEvents.at(-1).id };
    const view = () => queue.recordValidationView(root, target, 140);
    if (withView) target.viewId = view().id;
    const file = path.join(root, filename), queueFile = path.join(root, "tasks.json");
    return { root, file, queueFile, target, view, bytes: () => fs.readFileSync(file), queueBytes: () => fs.readFileSync(queueFile),
        prepare: () => delivery.prepare(root, target), inspect: () => delivery.inspect(root, target),
        start: (input, at) => delivery.recordAttempt(root, target, input, at), settle: (input, at) => delivery.recordProof(root, target, input, at) };
}

const request = state => ({ journalId: state.journalId, requestId: randomUUID(), priorCount: state.attempts.length });
const proof = (state, outcome = "acknowledged") => ({ journalId: state.journalId, attemptId: state.attempts.at(-1).id, outcome, evidenceId: randomUUID() });

function cut(f, phase, operation, input, at) {
    const result = spawnSync(process.execPath, [path.join(__dirname, "fixtures/validation-delivery-cut.js"), f.root, phase, operation,
        JSON.stringify(f.target), JSON.stringify(input), String(at)], { encoding: "utf8", timeout: 5000, windowsHide: true });
    assert.ifError(result.error);
    assert.equal(result.stdout, "");
    return result;
}

test("binds one existing validation completion and private view without changing the queue", t => {
    const f = fixture(t, false);
    for (const invalid of [{ ...f.target }, { ...f.target, viewId: `valview1.${"1".repeat(64)}` }]) {
        assert.throws(() => delivery.prepare(f.root, invalid), conflict);
    }
    assert.equal(fs.existsSync(f.file), false);
    f.target.viewId = f.view().id;
    const before = f.queueBytes();
    const ready = f.prepare();
    assert.equal(ready.status, "prepared");
    for (const key of Object.keys(f.target)) {
        assert.throws(() => delivery.prepare(f.root, { ...f.target, [key]: f.target[key] + "-other" }), conflict);
    }
    assert.throws(() => delivery.prepare(f.root, { ...f.target, receiver: "anything" }), conflict);
    assert.throws(() => f.start(request(ready), 139), conflict);
    const first = request(ready), pending = f.start(first, 141), bytes = f.bytes();
    assert.equal(pending.status, "awaiting-proof");
    assert.deepEqual(f.start(first, 142), pending);
    assert.throws(() => f.start(request(pending), 146), conflict);
    assert.throws(() => f.settle(proof(pending, "timeout"), 145), conflict);
    assert.deepEqual(f.bytes(), bytes);
    const acknowledged = proof(pending);
    const result = f.settle(acknowledged, 147), after = f.bytes();
    assert.equal(result.status, "acknowledged");
    assert.deepEqual(f.settle(acknowledged, 148), result);
    assert.deepEqual(f.prepare(), result);
    assert.throws(() => f.settle({ ...acknowledged, evidenceId: randomUUID() }, 149), conflict);
    assert.throws(() => f.start(request(result), 149), conflict);
    assert.deepEqual(f.bytes(), after);
    assert.deepEqual(f.queueBytes(), before);
    assert.equal(queue.list(f.root)[0].status, "completed");
    assert.equal(queue.claim(f.root, { at: 90000, worker: "fixture" }), null);
    assert.deepEqual(f.queueBytes(), before);
});

test("permits at most three explicit attempts, only after exact confirmed non-acceptance", t => {
    const f = fixture(t);
    let current = f.prepare(), last;
    const requestIds = [], attemptIds = [];
    for (let index = 0; index < 3; index++) {
        const at = 150 + 10 * index;
        const next = request(current);
        if (index > 0) assert.throws(() => f.start({ ...next, requestId: requestIds[0] }, at), conflict);
        current = f.start(next, at);
        const latest = current.attempts.at(-1);
        requestIds.push(next.requestId);
        attemptIds.push(latest.id);
        const evidence = proof(current, "confirmed-not-accepted");
        const bytes = f.bytes();
        assert.throws(() => f.settle({ ...evidence, journalId: randomUUID() }, at + 1), conflict);
        assert.throws(() => f.settle(evidence, at - 1), conflict);
        if (last) {
            assert.throws(() => f.settle(last, at + 1), conflict);
            assert.throws(() => f.settle({ ...evidence, evidenceId: last.evidenceId }, at + 1), conflict);
        }
        assert.deepEqual(f.bytes(), bytes);
        current = f.settle(evidence, at + 1);
        last = evidence;
        assert.equal(current.status, index === 2 ? "exhausted" : "confirmed-not-accepted");
    }
    assert.equal(new Set(attemptIds).size, 3);
    assert.throws(() => f.start(request(current), 190), conflict);
    assert.throws(() => f.start({ ...request(current), priorCount: 1 }, 190), conflict);
    assert.deepEqual(f.inspect(), current);
});

test("restart on both sides of attempt and proof publication never infers acknowledgement or retries", t => {
    const f = fixture(t);
    const prepared = f.prepare(), input = request(prepared);
    const first = cut(f, "before", "attempt", input, 150);
    assert.equal(first.status, 21, first.stderr);
    assert.deepEqual(f.inspect(), prepared);
    const second = cut(f, "after", "attempt", input, 150);
    assert.equal(second.status, 22, second.stderr);
    const pending = f.inspect();
    assert.equal(pending.status, "awaiting-proof");
    assert.deepEqual(f.start(input, 151), pending);
    assert.throws(() => f.start(request(pending), 60000), conflict);
    const ack = proof(pending);
    const third = cut(f, "before", "proof", ack, 160);
    assert.equal(third.status, 21, third.stderr);
    assert.deepEqual(f.inspect(), pending);
    const fourth = cut(f, "after", "proof", ack, 160);
    assert.equal(fourth.status, 22, fourth.stderr);
    const done = f.inspect();
    assert.equal(done.status, "acknowledged");
    assert.equal(done.attempts[0].receipt.evidenceId, ack.evidenceId);
    assert.deepEqual(f.settle(ack, 161), done);
});

test("no readback after the source changes, no sidecar in backup, and copied or malformed sidecars fail closed", t => {
    const f = fixture(t);
    const pending = f.start(request(f.prepare()), 150);
    const saved = f.queueBytes(), sidecar = f.bytes();
    const next = JSON.parse(saved);
    delete next.tasks[0].validationView;
    fs.writeFileSync(f.queueFile, JSON.stringify(next));
    assert.throws(f.inspect, conflict);
    assert.throws(() => f.settle(proof(pending), 160), conflict);
    assert.deepEqual(f.bytes(), sidecar);
    fs.writeFileSync(f.queueFile, saved);

    const target = path.join(f.root, "test.agent-os-backup.json");
    backup.exportBackup(f.root, target);
    const restored = backup.restoreBackup(f.root, target).root;
    assert.equal(fs.existsSync(path.join(restored, filename)), false);
    assert.throws(() => delivery.inspect(restored, f.target), conflict);
    fs.copyFileSync(f.file, path.join(restored, filename));
    assert.throws(() => delivery.inspect(restored, f.target), storeError);
    const tampered = JSON.parse(sidecar);
    tampered.attempts.push({ ...tampered.attempts[0], id: randomUUID(), requestId: randomUUID() });
    fs.writeFileSync(f.file, JSON.stringify(tampered));
    assert.throws(f.inspect, storeError);
    assert.throws(f.prepare, storeError);
});
