"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { randomUUID } = require("node:crypto");
const { spawnSync } = require("node:child_process");
const { test } = require("node:test");
const journal = require("../../agent/os/AppLifecycleJournal");
const RunLock = require("../../agent/persistence/RunLock");

const binding = Object.freeze({ catalogId: "sample-catalog", installationId: "sample-installation", projectId: "sample-project",
    lifecycleId: "sample-lifecycle", rootId: "sample-root", rootGeneration: "sample-generation",
    manifestDigest: "a".repeat(64), imageDigest: "b".repeat(64) });
const fileName = "app-lifecycle.v1.json";
const key = ({ timelineId, revision }) => ({ timelineId, revision });
const intent = (stage, action) => ({ ...key(stage), action, requestId: randomUUID() });
const evidence = (stage, observed) => ({ ...key(stage), ...stage.pending, observed, evidenceId: randomUUID() });
const conflict = { code: "OS_APP_LIFECYCLE_CONFLICT" };
const storeError = { code: "OS_APP_LIFECYCLE_STORE" };

function fixture(t, initialize = true) {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "app-lifecycle-")));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const file = path.join(root, fileName);
    const initial = initialize ? journal.initialize(root, binding) : null;
    return { root, file, initial, bytes: () => fs.readFileSync(file), inspect: () => journal.inspect(root, binding),
        record: input => journal.recordIntent(root, binding, input), observe: input => journal.recordObservation(root, binding, input) };
}

function cut(f, phase, operation, input) {
    const result = spawnSync(process.execPath, [path.join(__dirname, "fixtures/app-lifecycle-cut.js"), f.root, phase, operation,
        JSON.stringify(binding), JSON.stringify(input)], { encoding: "utf8", timeout: 5000, windowsHide: true });
    assert.ifError(result.error);
    assert.equal(result.stdout, "");
    return result;
}

test("records start and process-free suspension, resumes with a fresh launch, and stops", t => {
    const f = fixture(t);
    assert.deepEqual(f.initial, { ...key(f.initial), mode: "stopped", launchId: null, pending: null, last: null });
    const start = f.record(intent(f.initial, "start"));
    assert.equal(start.mode, "stopped");
    assert.equal(start.launchId, null);
    const running = f.observe(evidence(start, "running"));
    assert.equal(running.mode, "running");
    assert.equal(running.launchId, start.pending.launchId);
    const suspend = f.record(intent(running, "suspend"));
    assert.equal(suspend.pending.launchId, running.launchId);
    assert.throws(() => f.observe(evidence(suspend, "running")), conflict);
    const suspended = f.observe(evidence(suspend, "absent"));
    assert.equal(suspended.mode, "suspended");
    assert.equal(suspended.launchId, null);
    assert.throws(() => f.record(intent(suspended, "start")), conflict);
    const resume = f.record(intent(suspended, "resume"));
    assert.notEqual(resume.pending.launchId, running.launchId);
    const resumed = f.observe(evidence(resume, "running"));
    const stop = f.record(intent(resumed, "stop"));
    assert.equal(stop.pending.launchId, resumed.launchId);
    const stopped = f.observe(evidence(stop, "absent"));
    assert.equal(stopped.mode, "stopped");
    assert.equal(stopped.launchId, null);
    assert.equal(stopped.revision, 8);
    assert.deepEqual(f.inspect(), stopped);
});

test("fails closed on stale generation, changed scope, unknown observations, and competing operations", t => {
    const f = fixture(t);
    const s = intent(f.initial, "start");
    const pending = f.record(s);
    const before = f.bytes();
    for (const [name, value] of Object.entries(binding)) {
        const changed = { ...binding, [name]: value.startsWith("sample-") ? "other" : "c".repeat(64) };
        assert.throws(() => journal.recordIntent(f.root, changed, s), conflict, name);
        assert.throws(() => journal.recordObservation(f.root, changed, evidence(pending, "running")), conflict, name);
    }
    const checked = evidence(pending, "running");
    for (const bad of [{ observed: "unknown" }, { action: "__proto__" }, { revision: 0 }, { launchId: randomUUID() },
        { evidenceId: "pid-1234" }, { requestId: randomUUID() }, { timelineId: randomUUID() }, { childPid: 17 }]) {
        assert.throws(() => f.observe({ ...checked, ...bad }), conflict);
    }
    assert.throws(() => f.record(intent(pending, "start")), conflict);
    assert.throws(() => f.record({ ...s, action: "resume" }), conflict);
    assert.throws(() => f.record({ ...s, timelineId: randomUUID() }), conflict);
    assert.deepEqual(f.bytes(), before);
    const absent = f.observe(evidence(pending, "absent"));
    assert.equal(absent.mode, "stopped");
    assert.throws(() => f.observe(checked), conflict);
    const fresh = f.record(intent(absent, "start"));
    assert.notEqual(fresh.pending.launchId, pending.pending.launchId);
    assert.throws(() => f.record(s), conflict);
    assert.throws(() => f.observe({ ...checked, revision: fresh.revision }), conflict);
});

test("exact newest retries are readbacks; changed proofs and missing state are not adoption", t => {
    const f = fixture(t, false);
    const fake = { timelineId: randomUUID(), revision: 0 };
    assert.throws(() => f.record(intent(fake, "start")), conflict);
    assert.throws(f.inspect, conflict);
    assert.equal(fs.existsSync(f.file), false);
    const initial = journal.initialize(f.root, binding), request = intent(initial, "start");
    const pending = f.record(request);
    const snapshot = fs.statSync(f.file, { bigint: true });
    assert.deepEqual(journal.initialize(f.root, binding), pending);
    assert.deepEqual(f.record(request), pending);
    assert.equal(fs.statSync(f.file, { bigint: true }).ino, snapshot.ino);
    const proof = evidence(pending, "running");
    const done = f.observe(proof);
    const bytes = f.bytes();
    assert.deepEqual(f.observe(proof), done);
    assert.deepEqual(f.record(request), done);
    assert.throws(() => f.observe({ ...proof, evidenceId: randomUUID() }), conflict);
    assert.throws(() => f.record({ ...request, revision: done.revision }), conflict);
    assert.deepEqual(f.bytes(), bytes);
});

test("process exit before and after publication preserves the exact recoverable record", t => {
    const f = fixture(t), request = intent(f.initial, "start");
    const initialBytes = f.bytes();
    const before = cut(f, "before", "intent", request);
    assert.equal(before.status, 21, before.stderr);
    assert.deepEqual(f.bytes(), initialBytes);
    const after = cut(f, "after", "intent", request);
    assert.equal(after.status, 22, after.stderr);
    const pending = f.inspect();
    assert.equal(pending.pending.requestId, request.requestId);
    assert.deepEqual(f.record(request), pending);
    assert.throws(() => f.record(intent(pending, "start")), conflict);
    const pendingBytes = f.bytes(), proof = evidence(pending, "running");
    const interrupted = cut(f, "before", "observation", proof);
    assert.equal(interrupted.status, 21, interrupted.stderr);
    assert.deepEqual(f.bytes(), pendingBytes);
    const lost = cut(f, "after", "observation", proof);
    assert.equal(lost.status, 22, lost.stderr);
    const committed = f.inspect();
    assert.equal(committed.last.evidenceId, proof.evidenceId);
    assert.equal(committed.launchId, proof.launchId);
    assert.deepEqual(f.observe(proof), committed);
});

test("different directory, incomplete restore, corrupt data, and concurrent writer do not get a new journal", t => {
    const f = fixture(t), other = fixture(t, false);
    fs.copyFileSync(f.file, other.file);
    assert.throws(other.inspect, storeError);
    assert.throws(() => journal.initialize(other.root, binding), storeError);
    fs.writeFileSync(path.join(f.root, ".restore-in-progress"), "fixture");
    assert.throws(f.inspect, { code: "OS_STORE_RESTORE_INCOMPLETE" });
    fs.unlinkSync(path.join(f.root, ".restore-in-progress"));
    const old = f.bytes();
    const unlock = RunLock.acquire(f.root, { owner: "fixture" });
    try {
        const locked = cut(f, "after", "intent", intent(f.initial, "start"));
        assert.equal(locked.status, 1);
        assert.match(locked.stderr, /RUN_LOCKED/);
        assert.deepEqual(f.bytes(), old);
    } finally { unlock(); }
    for (const invalid of [Buffer.alloc(4097), Buffer.from([0xff]), Buffer.from('{"schemaVersion":2}'),
        Buffer.from(JSON.stringify({ ...JSON.parse(old), revision: 1 }))]) {
        fs.writeFileSync(f.file, invalid);
        assert.throws(f.inspect, storeError);
        assert.deepEqual(f.bytes(), invalid);
    }
});
