"use strict";

const { ContractError, validate } = require("./Contracts");
const { read } = require("./TaskStore");
const { taskWake } = require("./QueueWake");

const statusPhase = Object.freeze({ queued: "waiting", blocked: "review-required", paused: "paused", failed: "failed", cancelled: "cancelled" });

function find(root, id) {
    const row = read(root).tasks.find(task => task.id === id);
    if (!row) throw new ContractError("OS_TASK_NOT_FOUND", "No validation task with that exact ID exists in this store.");
    return row;
}

function report(root, id) {
    const row = find(root, id);
    const last = row.attempts.at(-1);
    const proof = last?.checkpoint;
    const activeProof = proof && ["running", "completed"].includes(row.status);
    const completed = activeProof ? ["validate-manifest"] : [];
    const remaining = activeProof ? ["finalize-task"] : ["validate-manifest", "finalize-task"];
    let phase = statusPhase[row.status];
    if (row.status === "running") phase = proof ? "proof-recorded" : "validating";
    if (row.status === "completed") {
        phase = proof ? "complete" : "historical-completion";
        if (proof) completed.push("finalize-task");
        remaining.length = 0;
    }
    const blocker = row.status === "blocked" ? { reason: "validation-review", action: "approve-or-refuse-review" } :
        row.status === "paused" ? { reason: "paused-by-operator", action: "resume-or-cancel" } : null;
    const review = row.review ? {
        requestedAt: row.review.requestedAt, requestedBy: row.review.requestedBy, reason: row.review.reason,
        capability: row.review.capability, decision: row.review.decision, decidedAt: row.review.decidedAt, decidedBy: row.review.decidedBy
    } : null;
    return validate("workerReport", {
        schemaVersion: 1, kind: row.kind, taskId: row.id, packageId: row.manifest.id, scope: row.manifest.scope,
        status: row.status, updatedAt: row.updatedAt, result: row.result, phase,
        attempt: last ? { id: last.id, worker: last.worker, outcome: last.outcome, number: last.number } : null,
        evidence: proof ? { check: "manifest-schema-and-digest", at: proof.at,
            binding: proof.evidenceVersion === 1 ? "task-and-attempt-v1" : "nested-attempt", metrics: proof.metrics ?? null } : null,
        completed, remaining, blocker, review, nextWake: taskWake(row), changedFiles: []
    });
}

// Existing validated queue data only. This portable diagnostic intentionally
// omits the private submission key, lease, manifest and proof digest.
function trace(root, id) {
    const row = find(root, id);
    return {
        schemaVersion: 1, kind: "manifest-validation-attempt-trace", taskId: row.id,
        packageId: row.manifest.id, scope: row.manifest.scope, status: row.status,
        priorAttemptCount: row.priorAttemptCount,
        ...(row.runId ? { runId: row.runId, correlationId: row.requestId } : {}),
        ...(row.assignmentHistory ? { assignmentHistory: row.assignmentHistory } : {}),
        ...(row.sessionRef ? { sessionRef: row.sessionRef } : {}),
        ...(row.controlAudit ? { controlAudit: row.controlAudit } : {}),
        ...(row.validationEvents ? { validationEvents: row.validationEvents } : {}),
        ...(row.validationView ? { validationView: { ...row.validationView } } : {}),
        attempts: row.attempts.map(attempt => ({
            attemptId: attempt.id, number: attempt.number, worker: attempt.worker,
            startedAt: attempt.startedAt, endedAt: attempt.endedAt, outcome: attempt.outcome,
            checkpointRecorded: attempt.checkpoint !== null
        }))
    };
}

module.exports = { report, trace };
