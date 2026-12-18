"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const { execFileSync } = require("node:child_process");
const { validate } = require("../../agent/os/Contracts");
const queue = require("../../agent/os/TaskStore");
const { activeAttempt, digestManifest } = require("../../agent/os/TaskHistory");
const { report, trace } = require("../../agent/os/TaskReport");
const manifest = require("../../docs/agent-os/example-card.json");

function fixture(run) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "worker-report café-"));
    try { run(root); } finally { fs.rmSync(root, { recursive: true, force: true }); }
}

test("validated reports distinguish review, due time, active proof, and completed acceptance", () => fixture(root => {
    const id = queue.enqueue(root, manifest, { at: 100, readyAt: 2000, holdForReview: true });
    const row = () => report(root, id);
    const blocked = row();
    assert.equal(blocked.schemaVersion, 1);
    assert.equal(blocked.status, "blocked");
    assert.equal(blocked.phase, "review-required");
    assert.deepEqual(blocked.blocker, { action: "approve-or-refuse-review", reason: "validation-review" });
    assert.equal(blocked.nextWake, null);
    assert.equal(blocked.attempt, null);
    assert.deepEqual(blocked.review, { requestedAt: 100, requestedBy: "local-operator", reason: "validation-review", capability: "validate-manifest",
        decision: "pending", decidedAt: null, decidedBy: null });
    assert.deepEqual(blocked.remaining, ["validate-manifest", "finalize-task"]);
    queue.reviewTask(root, id, true, 150);
    assert.deepEqual(row().nextWake, { at: 2000, taskId: id, wakeId: id, reason: "ready-at" });
    assert.equal(row().blocker, null);
    assert.equal(row().review.decision, "approved");
    assert.equal(row().review.decidedBy, "local-operator");
    assert.equal(row().review.decidedAt, 150);
    const claim = queue.claim(root, { worker: "worker-report-fixture", at: 2000 });
    const attemptId = activeAttempt(claim).id;
    const active = row();
    assert.equal(active.taskId, id);
    assert.equal(active.phase, "validating");
    assert.equal(active.evidence, null);
    assert.deepEqual(active.attempt, { id: attemptId, worker: "worker-report-fixture", number: 1, outcome: "running" });
    assert.equal(active.nextWake.reason, "lease-expiry");
    assert.throws(() => queue.finish(root, id, claim.lease.token, true, 2001), { code: "OS_TASK_EVIDENCE_MISSING" });
    queue.checkpoint(root, id, claim.lease.token, { attemptId, digest: digestManifest(manifest) }, 2002);
    const recorded = row();
    assert.equal(recorded.phase, "proof-recorded");
    assert.deepEqual(recorded.evidence, { check: "manifest-schema-and-digest", at: 2002, binding: "task-and-attempt-v1", metrics: null });
    assert.equal(recorded.status, "running");
    assert.deepEqual(recorded.completed, ["validate-manifest"]);
    assert.deepEqual(recorded.remaining, ["finalize-task"]);
    queue.finish(root, id, claim.lease.token, true, 2003);
    const done = row();
    assert.equal(done.phase, "complete");
    assert.deepEqual(done.completed, ["validate-manifest", "finalize-task"]);
    assert.deepEqual(done.remaining, []);
    assert.deepEqual(done.changedFiles, []);
    assert.equal(done.nextWake, null);
    for (const invalid of [{ ...done, evidence: null }, { ...done, attempt: { ...done.attempt, outcome: "running" } },
        { ...done, attempt: { ...done.attempt, outcome: "paused" } }, { ...done, changedFiles: ["src/example"] }, { ...blocked, blocker: null }, { ...done, manifest }]) {
        assert.throws(() => validate("workerReport", invalid), { code: "OS_INVALID_CONTRACT" });
    }
    assert.doesNotMatch(JSON.stringify(done), /leaseToken|consumerDigest|text-card|fixture-secret/);
    assert.ok(!JSON.stringify(done).includes(claim.lease.token));
    const cli = path.resolve(__dirname, "../../bin/agent-os-catalog.js");
    const file = path.join(root, "tasks.json");
    const before = fs.readFileSync(file);
    const output = execFileSync(process.execPath, [cli, root, "report", id], { encoding: "utf8", timeout: 8000 });
    assert.deepEqual(JSON.parse(output), done);
    assert.deepEqual(fs.readFileSync(file), before);
    assert.throws(() => report(root, "missing"), { code: "OS_TASK_NOT_FOUND" });
}));

test("a paused proof is not credit for a future attempt; a v1 result has no invented proof", () => fixture(root => {
    const id = queue.enqueue(root, manifest, { at: 10 });
    const first = queue.claim(root, { at: 10, worker: "worker-report-fixture" });
    queue.checkpoint(root, id, first.lease.token, { attemptId: activeAttempt(first).id, digest: digestManifest(manifest) }, 11);
    queue.control(root, id, "pause", 12);
    assert.deepEqual(report(root, id).blocker, { reason: "paused-by-operator", action: "resume-or-cancel" });
    assert.deepEqual(report(root, id).completed, []);
    assert.equal(report(root, id).nextWake, null);
    queue.control(root, id, "resume", 13);
    assert.deepEqual(report(root, id).completed, []);
    assert.equal(report(root, id).nextWake.at, 13);
    const prior = { id, kind: "validate-manifest", manifest, status: "completed", createdAt: 10,
        updatedAt: 11, readyAt: 10, result: "manifest-valid", attempt: 1, lease: null };
    fs.writeFileSync(path.join(root, "tasks.json"), JSON.stringify({ schemaVersion: 1, tasks: [prior] }));
    const historical = report(root, id);
    assert.equal(historical.phase, "historical-completion");
    assert.equal(historical.attempt, null);
    assert.equal(historical.evidence, null);
    assert.deepEqual(historical.completed, []);
    const before = fs.readFileSync(path.join(root, "tasks.json"));
    assert.deepEqual(trace(root, id), { schemaVersion: 1, kind: "manifest-validation-attempt-trace", taskId: id, packageId: manifest.id,
        scope: manifest.scope, status: "completed", priorAttemptCount: 1, attempts: [] });
    assert.deepEqual(fs.readFileSync(path.join(root, "tasks.json")), before);
    assert.throws(() => trace(root, "missing"), { code: "OS_TASK_NOT_FOUND" });
}));

test("a fresh process reports real validation measurements without exposing the manifest", () => fixture(root => {
    const sample = { ...manifest, view: { ...manifest.view, body: "private-fixture-canary" } };
    const id = queue.enqueue(root, sample);
    const cli = path.resolve(__dirname, "../../bin/agent-os-catalog.js");
    const invoke = (...args) => JSON.parse(execFileSync(process.execPath, [cli, root, ...args], { encoding: "utf8", timeout: 8000 }));
    assert.deepEqual(invoke("work-once"), { taskId: id, accepted: true });
    const outcome = invoke("report", id);
    assert.equal(outcome.phase, "complete");
    assert.equal(outcome.evidence.binding, "task-and-attempt-v1");
    assert.ok(outcome.evidence.metrics.rssBytes > 0);
    assert.doesNotMatch(JSON.stringify(outcome), /private-fixture-canary|"digest"|"lease"/);
    const fail = queue.enqueue(root, sample, { at: 20, retryPolicy: { maxAttempts: 1 } });
    const attempt = queue.claim(root, { worker: "worker-report-fixture", at: 20 });
    queue.finish(root, fail, attempt.lease.token, false, 21);
    const failed = invoke("report", fail);
    assert.equal(failed.phase, "failed");
    assert.equal(failed.result, "max-attempts");
    assert.equal(failed.attempt.outcome, "worker-failed");
    assert.equal(failed.evidence, null);
    assert.equal(failed.nextWake, null);
}));
