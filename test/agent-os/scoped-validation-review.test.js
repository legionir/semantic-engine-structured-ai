"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const queue = require("../../agent/os/TaskStore");
const { runManager } = require("../../agent/runtime/RunManager");
const { restrict } = require("../../agent/runtime/RunProjectAccess");
const { createProjectContext } = require("../../agent/projects/ProjectContext");
const { emit } = require("../../agent/events");
const sessions = require("../../agent/persistence/SessionRepository");
const { admitFromCurrentSession, admitHeldFromCurrentSession, status } = require("../../agent/os/ProjectValidationAdmission");
const example = require("../../docs/agent-os/example-card.json");

const projectId = "prj-exact-review-fixture";
const marker = "only synthetic session message, not review data";
const manifest = { ...example, scope: { kind: "project", id: projectId } };
const runId = "run-2026-08-08T10-11-12-013Z";
const sessionId = "s-2026-08-08T10-11-12-013Z-s0y13";
const turnId = "turn-111-1";
const at = 100;

function fixture(t) {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "scoped-validation-review-")));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const file = path.join(root, "tasks.json");
    return { root, file, bytes: () => fs.readFileSync(file) };
}

function hold(f, options = {}) {
    const taskId = queue.enqueue(f.root, manifest, { holdForReview: true, at, readyAt: 1000, runId,
        requestId: `pvalrun1.${"a".repeat(64)}`, sessionRef: { schemaVersion: 1, sessionId, turnId }, ...options });
    return { taskId, projectId, runId, sessionId, turnId };
}

const choice = (target, preview, decision = "approve") => ({ target, fingerprint: preview.fingerprint, decision });

test("only exact saved Run/Session admission can create a guarded hold through the private adapter", async t => {
    const f = fixture(t), store = path.join(f.root, "queue"), dataRoot = path.join(f.root, "session-store");
    const body = { request_key: "synthetic-review-request", manifest };
    const session = sessions.emptySession(), savedTurn = `turn-${Date.now()}-1`;
    const run = runManager.createRun({ project: createProjectContext({ id: projectId, rootPath: f.root, dataRoot }),
        projectAccess: restrict(projectId), turnId: savedTurn });
    const previous = process.env.SESSIONS_ENABLED;
    process.env.SESSIONS_ENABLED = "true";
    t.after(() => { if (previous === undefined) delete process.env.SESSIONS_ENABLED; else process.env.SESSIONS_ENABLED = previous; });
    const admit = () => admitHeldFromCurrentSession(store, projectId, body, session.id);
    assert.throws(admit, { code: "OS_PROJECT_VALIDATION_RUN_SCOPE" });
    let task;
    await runManager.execute(run, () => {
        assert.throws(admit, { code: "OS_PROJECT_VALIDATION_SESSION" });
        const message = { role: "user", turn_id: savedTurn, content: marker };
        const owner = emit("session:message", { session: session.id, project_id: projectId, background: true, message });
        const start = emit("run:start", { turn_id: savedTurn, task: marker, continued: false });
        Object.assign(session, { project_id: projectId, messages: [message], events: [owner, start] });
        sessions.saveSession(session, dataRoot);
        task = admit();
        assert.deepEqual(admit(), task);
        assert.throws(() => admitFromCurrentSession(store, projectId, body, session.id), { code: "OS_TASK_REQUEST_CONFLICT" });
    });
    const target = { taskId: task.task_id, projectId, runId: run.runId, sessionId: session.id, turnId: savedTurn };
    const preview = queue.prepareExactReview(store, target);
    assert.equal(preview.status, "pending");
    assert.equal(preview.capability, "validate-manifest");
    assert.equal(await status(store, projectId, task.task_id), null);
    assert.equal(queue.claim(store, { worker: "fixture" }), null);
    assert.doesNotMatch(JSON.stringify(preview), /sessionId|turnId|runId|correlationId|only synthetic/);
    assert.doesNotMatch(fs.readFileSync(path.join(store, "tasks.json"), "utf8"), /only synthetic/);
});

test("exact approval fences scope, schedule, state, operating directory and legacy review path", t => {
    const f = fixture(t), target = hold(f);
    const preview = queue.prepareExactReview(f.root, target);
    const input = choice(target, preview), initial = f.bytes();
    for (const field of Object.keys(target)) {
        const wrong = { ...target, [field]: `${target[field]}-other` };
        assert.equal(queue.prepareExactReview(f.root, wrong), null);
        assert.equal(queue.decideExactReview(f.root, { ...input, target: wrong }, 200), false);
    }
    assert.equal(queue.reviewTask(f.root, target.taskId, true, 200), false);
    assert.equal(queue.requestWake(f.root, target.taskId, "wake-fixture", 200), false);
    assert.equal(queue.decideExactReview(f.root, { ...input, decision: true }, 200), false);
    assert.equal(queue.decideExactReview(f.root, { ...input, gatewayCached: true }, 200), false);
    assert.equal(queue.decideExactReview(f.root, input, at - 1), false);
    assert.deepEqual(f.bytes(), initial);

    const other = fixture(t);
    fs.copyFileSync(f.file, other.file);
    assert.notEqual(queue.prepareExactReview(other.root, target).fingerprint, preview.fingerprint);
    assert.equal(queue.decideExactReview(other.root, input, 200), false);
    assert.deepEqual(other.bytes(), initial);
    const changed = JSON.parse(initial);
    changed.tasks[0].readyAt = 1001;
    changed.tasks[0].manifest.name = "Synthetic changed package";
    fs.writeFileSync(f.file, JSON.stringify(changed));
    assert.equal(queue.decideExactReview(f.root, input, 200), false);
    const fresh = queue.prepareExactReview(f.root, target);
    assert.notEqual(fresh.fingerprint, preview.fingerprint);
    assert.equal(queue.decideExactReview(f.root, choice(target, fresh), 200), true);
    assert.equal(queue.decideExactReview(f.root, choice(target, fresh), 201), false);
    const reviewed = queue.read(f.root).tasks[0];
    assert.equal(reviewed.review.decision, "approved");
    assert.equal(reviewed.review.decidedAt, 200);
    assert.equal(reviewed.readyAt, 1001);
    assert.equal(queue.claim(f.root, { at: 1000, worker: "fixture" }), null);
    assert.equal(queue.claim(f.root, { at: 1001, worker: "fixture" }).id, target.taskId);
});

test("explicit refusal and operator cancellation prevent claims, while existing unlinked review is unchanged", t => {
    const f = fixture(t);
    const refused = hold(f), preview = queue.prepareExactReview(f.root, refused);
    assert.equal(queue.decideExactReview(f.root, choice(refused, preview, "refuse"), 200), true);
    assert.equal(queue.decideExactReview(f.root, choice(refused, preview), 201), false);
    assert.equal(queue.read(f.root).tasks[0].review.decision, "refused");
    const cancelled = hold(f, { requestId: `pvalrun1.${"b".repeat(64)}` });
    const cancelledReview = queue.prepareExactReview(f.root, cancelled);
    assert.equal(queue.control(f.root, cancelled.taskId, "cancel", 201), true);
    const final = f.bytes();
    assert.equal(queue.decideExactReview(f.root, choice(cancelled, cancelledReview), 211), false);
    assert.equal(queue.claim(f.root, { at: 2000, worker: "fixture" }), null);
    assert.deepEqual(f.bytes(), final);
    const legacy = queue.enqueue(f.root, manifest, { holdForReview: true, at });
    assert.equal(queue.reviewTask(f.root, legacy, true, 300), true);
    assert.equal(queue.claim(f.root, { at: 300, worker: "fixture" }).id, legacy);
});
