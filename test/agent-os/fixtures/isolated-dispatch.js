"use strict";

// Unmounted synthetic adapter for the dispatch contract experiment. This file
// is never imported by Core. It supplies no runtime identity or worker tools.
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const path = require("node:path");
const store = require("../../../agent/os/TaskStore");
const { activeAttempt, digestManifest } = require("../../../agent/os/TaskHistory");

const scopes = Object.freeze({ "fixture-alpha": "fixture-project-alpha", "fixture-beta": "fixture-project-beta" });
const keys = /^[a-z0-9]{1,24}$/;
function rootFor(home, actor, project) {
    if (!Object.hasOwn(scopes, actor) || scopes[actor] !== project) return null;
    return path.join(home, scopes[actor]);
}

function submit(home, actor, project, key, variant = "original") {
    const root = rootFor(home, actor, project);
    if (!root) return { status: 403 };
    assert.match(key, keys);
    assert.ok(["original", "changed"].includes(variant));
    const correlationId = createHash("sha256").update(JSON.stringify([actor, project, key])).digest("hex");
    const manifest = {
        schemaVersion: 1, id: "fixture.validation-card", name: "Fixture validation card", version: "1.0.0", type: "application",
        scope: { kind: "project", id: project }, sdkVersion: 1, runtime: { kind: "declarative", entry: "text-card" },
        capabilities: [], dependencies: [], view: { kind: "text-card", body: `Synthetic fixture text: ${variant}` },
    };
    try {
        const taskId = store.enqueue(root, manifest, { at: 1000, requestId: correlationId,
            retryPolicy: { maxAttempts: 2, baseMs: 100, maxMs: 100 } });
        return { status: 202, project, taskId, correlationId };
    } catch (error) {
        if (error.code === "OS_TASK_REQUEST_CONFLICT") return { status: 409 };
        throw error;
    }
}

function read(home, actor, project, id) {
    const root = rootFor(home, actor, project);
    if (!root) return { status: 403 };
    const row = store.read(root).tasks.find(task => task.id === id);
    if (!row) return { status: 404 };
    return { status: 200, project, taskId: id, correlationId: row.requestId, state: row.status,
        attempts: row.attempts.map(({ id: attemptId, outcome }) => ({ attemptId, outcome })) };
}

function recordProof(root, attempt, at) {
    return store.checkpoint(root, attempt.id, attempt.lease.token, {
        attemptId: activeAttempt(attempt).id, digest: digestManifest(attempt.manifest)
    }, at);
}

function child([mode, home, actor, project, key]) {
    if (mode === "lose-ack") {
        // Deliberately exit after the real put returned and before any reply.
        assert.equal(submit(home, actor, project, key).status, 202);
        process.exitCode = 73;
        return;
    }
    assert.equal(mode, "hold-proof");
    const root = rootFor(home, actor, project);
    assert.ok(root && process.send);
    const attempt = store.claim(root, { at: 1010, leaseMs: 10, worker: "heldfixture" });
    assert.ok(attempt);
    process.once("message", command => {
        assert.equal(command, "record-proof");
        assert.equal(recordProof(root, attempt, 1011), true);
        // Never settle completion here. The parent kills this controller.
        process.send({ stage: "proof-durable" });
    });
    process.send({ stage: "held", taskId: attempt.id, attemptId: activeAttempt(attempt).id });
}

if (require.main === module) child(process.argv.slice(2));
module.exports = { read, recordProof, rootFor, submit };
