"use strict";

const { createHash, randomUUID } = require("crypto");
const { validate } = require("./Contracts");

const digestPattern = /^[a-f0-9]{64}$/;
const attemptPattern = /^attempt-[a-f0-9-]{36,64}$/;
const workerPattern = /^[a-z][a-z0-9-]{0,63}$/;
const requestPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
const EVIDENCE_VERSION = 1;
const outcomes = new Set(["running", "completed", "recovered", "interrupted", "worker-failed", "paused", "cancelled"]);

function digestManifest(manifest) {
    return createHash("sha256").update(JSON.stringify(manifest)).digest("hex");
}

function validTime(at) {
    return Number.isSafeInteger(at) && at >= 0 && at < Number.MAX_SAFE_INTEGER - 30_000;
}

function migrateRow(row) {
    if (!row || typeof row !== "object") return row;
    const active = row.status === "running" && row.lease && Number.isInteger(row.attempt) && row.attempt > 0;
    const attempts = active ? [{
        id: `attempt-${createHash("sha256").update(`${row.id}:${row.attempt}:v1`).digest("hex")}`,
        number: row.attempt, worker: row.lease.worker, startedAt: null, endedAt: null, outcome: "running", checkpoint: null
    }] : [];
    return { ...row, priorAttemptCount: row.attempt - attempts.length, attempts, priority: 1, requestId: null, requestedReadyAt: null, lastWake: null, review: null };
}

function activeAttempt(row) {
    return row.status === "running" ? row.attempts.at(-1) : null;
}

function validReview(row) {
    const review = row.review;
    if (review === undefined || review === null) return row.status !== "blocked";
    if (!review || !validTime(review.requestedAt) || review.requestedBy !== "local-operator" ||
        review.reason !== "validation-review" || review.capability !== "validate-manifest") return false;
    if (review.decision === "pending") {
        return row.status === "blocked" && row.attempt === 0 && review.decidedAt === null && review.decidedBy === null;
    }
    if (!validTime(review.decidedAt) || review.decidedBy !== "local-operator" || row.status === "blocked") return false;
    if (review.decision === "refused" || review.decision === "cancelled") return row.status === "cancelled" && row.attempt === 0;
    return review.decision === "approved";
}

function validMetrics(metrics) {
    try { validate("workerMetrics", metrics); return true; }
    catch (error) { if (error.code !== "OS_INVALID_CONTRACT") throw error; return false; }
}

function checkpointMatches(proof, row, attempt) {
    const binding = ["evidenceVersion", "taskId", "attemptId"];
    // Prior v3 (and migrated v2) snapshots stored only nested digest evidence.
    // Keep those records readable without inventing a version or binding.
    if (!binding.some(key => Object.hasOwn(proof, key))) return true;
    return binding.every(key => Object.hasOwn(proof, key)) && proof.evidenceVersion === EVIDENCE_VERSION &&
        proof.taskId === row.id && proof.attemptId === attempt.id;
}

function evidenceFor(row, attempt, proof, at) {
    return { evidenceVersion: EVIDENCE_VERSION, taskId: row.id, attemptId: attempt.id,
        digest: proof.digest, at, ...(proof.metrics ? { metrics: { ...proof.metrics } } : {}) };
}

function validHistory(row) {
    if (!validReview(row)) return false;
    const { attempts, priorAttemptCount: prior } = row;
    if (!Array.isArray(attempts) || !Number.isInteger(prior) || prior < 0 || attempts.length + prior !== row.attempt ||
        !Number.isInteger(row.priority) || row.priority < 0 || row.priority > 3 ||
        (row.requestedReadyAt !== null && !validTime(row.requestedReadyAt)) ||
        (row.requestId !== null && (typeof row.requestId !== "string" || !requestPattern.test(row.requestId))) ||
        (row.lastWake !== null && (!row.lastWake || typeof row.lastWake.id !== "string" || !requestPattern.test(row.lastWake.id) ||
            !validTime(row.lastWake.at) || row.lastWake.reason !== "operator-event"))) return false;
    const ids = new Set();
    let expectedDigest;
    for (const [index, attempt] of attempts.entries()) {
        if (!attempt || typeof attempt.id !== "string" || !attemptPattern.test(attempt.id) || ids.has(attempt.id) ||
            attempt.number !== prior + index + 1 || typeof attempt.worker !== "string" || !workerPattern.test(attempt.worker) ||
            (attempt.startedAt !== null && !validTime(attempt.startedAt)) || !outcomes.has(attempt.outcome)) return false;
        ids.add(attempt.id);
        if (attempt.outcome === "running") {
            if (row.status !== "running" || index !== attempts.length - 1 || attempt.endedAt !== null || row.lease.worker !== attempt.worker) return false;
        } else if (!validTime(attempt.endedAt)) return false;
        if (["completed", "recovered"].includes(attempt.outcome) && attempt.checkpoint === null) return false;
        if (attempt.checkpoint !== null) {
            expectedDigest ??= digestManifest(row.manifest);
            const proof = attempt.checkpoint;
            if (!proof || typeof proof.digest !== "string" || !digestPattern.test(proof.digest) || proof.digest !== expectedDigest || !validTime(proof.at) ||
                ["interrupted", "worker-failed"].includes(attempt.outcome) || !checkpointMatches(proof, row, attempt) ||
                (proof.metrics !== undefined && !validMetrics(proof.metrics))) return false;
        }
    }
    if (row.status === "running" && activeAttempt(row)?.outcome !== "running") return false;
    if (row.status === "completed" && attempts.length && !["completed", "recovered"].includes(attempts.at(-1).outcome)) return false;
    return true;
}

function createAttempt(row, worker, at) {
    const record = { id: `attempt-${randomUUID()}`, number: ++row.attempt, worker, startedAt: at, endedAt: null, outcome: "running", checkpoint: null };
    row.attempts.push(record);
    return record;
}

function closeAttempt(row, at, outcome) {
    const attempt = activeAttempt(row);
    if (attempt) {
        attempt.endedAt = at;
        attempt.outcome = outcome;
    }
}

module.exports = { requestPattern, digestManifest, validTime, migrateRow, activeAttempt, validHistory, validMetrics, evidenceFor, createAttempt, closeAttempt };
