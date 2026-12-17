"use strict";

const fs = require("fs");
const path = require("path");
const { randomUUID } = require("crypto");
const { ContractError, validate } = require("./Contracts");
const AtomicFile = require("../persistence/AtomicFile");
const RunLock = require("../persistence/RunLock");
const history = require("./TaskHistory");
const { requireReady, requireReadyAsync } = require("./StoreGuard");

const MAX_BYTES = 1024 * 1024;
const MAX_TASKS = 200;
const { MAX_ATTEMPTS, validTime, activeAttempt, requestPattern } = history;
const MAX_PREVIEW_LEASE_MS = 10_000;
const MIN_RETRY_BACKOFF_MS = 500;
const TERMINAL = new Set(["completed", "failed", "cancelled"]);
const STATES = new Set(["queued", "running", "paused", "blocked", ...TERMINAL]);
const safeId = /^[a-z][a-z0-9-]{0,63}$/;
const resultCodes = new Set(["manifest-valid", "interrupted", "worker-failed", "max-attempts"]);

function error(code, message) { return new ContractError(code, message); }
function corrupt() { return error("OS_TASK_STORE_INVALID", "The task store is invalid; it was not modified."); }
function now(time) {
    if (!validTime(time)) throw error("OS_TASK_INPUT", "Invalid task time.");
    return time;
}

function verify(state) {
    if (![1, 2].includes(state?.schemaVersion) || !Array.isArray(state.tasks) || state.tasks.length > MAX_TASKS) throw corrupt();
    if (state.schemaVersion === 1) state = { schemaVersion: 2, tasks: state.tasks.map(history.migrateRow) };
    const ids = new Set();
    const requestIds = new Set();
    for (const row of state.tasks) {
        if (!row || !/^[a-f0-9-]{36}$/.test(row.id) || ids.has(row.id) || !STATES.has(row.status) ||
            !validTime(row.createdAt) || !validTime(row.readyAt) || !validTime(row.updatedAt) ||
            !Number.isInteger(row.attempt) || row.attempt < 0 || row.attempt > MAX_ATTEMPTS ||
            (row.result !== null && !resultCodes.has(row.result))) throw corrupt();
        ids.add(row.id);
        if (row.kind !== "validate-manifest") throw corrupt();
        validate("manifest", row.manifest);
        if (row.status === "running") {
            if (!row.lease || row.attempt < 1 || !/^[a-f0-9-]{36}$/.test(row.lease.token) || !validTime(row.lease.until) || typeof row.lease.worker !== "string" || !safeId.test(row.lease.worker)) throw corrupt();
        } else if (row.lease !== null) throw corrupt();
        if (row.status === "completed" && row.result !== "manifest-valid") throw corrupt();
        if (!history.validHistory(row) || (row.requestId && requestIds.has(row.requestId))) throw corrupt();
        if (row.requestId) requestIds.add(row.requestId);
    }
    return state;
}

function read(root) {
    requireReady(root);
    let fd;
    try {
        fd = fs.openSync(path.join(root, "tasks.json"), "r");
    } catch (err) {
        if (err.code === "ENOENT") return { schemaVersion: 2, tasks: [] };
        throw err;
    }
    let text;
    try {
        const details = fs.fstatSync(fd);
        if (!details.isFile() || details.size > MAX_BYTES) throw corrupt();
        const buffer = Buffer.alloc(details.size + 1);
        const length = fs.readSync(fd, buffer, 0, buffer.length, 0);
        if (length !== details.size) throw corrupt();
        text = buffer.toString("utf8", 0, length);
    } finally {
        fs.closeSync(fd);
    }
    return parse(text);
}

function parse(text) {
    try { return verify(JSON.parse(text)); }
    catch (err) { if (err instanceof SyntaxError) throw corrupt(); throw err; }
}

async function readForDisplay(root) {
    await requireReadyAsync(root);
    let file;
    try { file = await fs.promises.open(path.join(root, "tasks.json"), "r"); }
    catch (error) { if (error.code === "ENOENT") return { schemaVersion: 2, tasks: [] }; throw error; }
    try {
        const details = await file.stat();
        if (!details.isFile() || details.size > MAX_BYTES) throw corrupt();
        const buffer = Buffer.alloc(details.size + 1);
        let length = 0;
        while (length < buffer.length) {
            const { bytesRead } = await file.read(buffer, length, buffer.length - length, length);
            if (!bytesRead) break;
            length += bytesRead;
        }
        if (length !== details.size) throw corrupt();
        return parse(buffer.toString("utf8", 0, length));
    } finally { await file.close(); }
}

function modify(root, operation) {
    requireReady(root);
    fs.mkdirSync(root, { recursive: true, mode: 0o700 });
    const release = RunLock.acquire(root, { owner: "agent-os-task-store" });
    try {
        const state = read(root);
        const before = JSON.stringify(state);
        const result = operation(state.tasks);
        const encoded = JSON.stringify(verify(state));
        if (encoded !== before) {
            if (Buffer.byteLength(encoded) + 1 > MAX_BYTES) throw error("OS_TASK_STORE_FULL", "The task store is full.");
            AtomicFile.writeFile(path.join(root, "tasks.json"), encoded + "\n", { mode: 0o600, fsync: true, syncDir: true });
        }
        return result;
    } finally {
        release();
    }
}

function enqueue(root, input, options = {}) {
    const { at = Date.now(), readyAt = at, priority = 1, requestId = null, holdForReview = false } = options;
    const requestedReadyAt = options.readyAt ?? null;
    const manifest = structuredClone(validate("manifest", input));
    if (typeof holdForReview !== "boolean" || !Number.isInteger(priority) || priority < 0 || priority > 3 ||
        (requestId !== null && (typeof requestId !== "string" || !requestPattern.test(requestId)))) throw error("OS_TASK_INPUT", "Invalid submission options.");
    const review = holdForReview ? { requestedAt: at, requestedBy: "local-operator", capability: "validate-manifest",
        reason: "validation-review", decision: "pending", decidedAt: null, decidedBy: null } : null;
    const row = { id: randomUUID(), kind: "validate-manifest", manifest, status: review ? "blocked" : "queued", createdAt: now(at),
        updatedAt: at, readyAt: now(readyAt), result: null, attempt: 0, lease: null, attempts: [], priorAttemptCount: 0, priority, requestId, requestedReadyAt, lastWake: null, review };
    return modify(root, tasks => {
        const existing = requestId && tasks.find(item => item.requestId === requestId);
        if (existing) {
            if (history.digestManifest(existing.manifest) !== history.digestManifest(manifest) || existing.priority !== priority || existing.requestedReadyAt !== requestedReadyAt || Boolean(existing.review) !== holdForReview) {
                throw error("OS_TASK_REQUEST_CONFLICT", "The request ID is already in use by another task.");
            }
            return existing.id;
        }
        if (tasks.length >= MAX_TASKS) throw error("OS_TASK_STORE_FULL", "The task store reached its limit.");
        tasks.push(row);
        return row.id;
    });
}

function retry(row, at, reason) {
    history.closeAttempt(row, at, reason);
    row.lease = null;
    row.updatedAt = at;
    if (row.attempt >= MAX_ATTEMPTS) {
        row.status = "failed";
        row.result = "max-attempts";
    } else {
        row.status = "queued";
        row.result = reason;
        row.readyAt = at + MIN_RETRY_BACKOFF_MS * 2 ** (row.attempt - 1);
    }
}

function complete(row, at, outcome) {
    history.closeAttempt(row, at, outcome);
    row.lease = null;
    row.status = "completed";
    row.result = "manifest-valid";
    row.updatedAt = at;
}

function claim(root, { at = Date.now(), leaseMs = MAX_PREVIEW_LEASE_MS, worker } = {}) {
    now(at);
    if (typeof worker !== "string" || !safeId.test(worker)) throw error("OS_TASK_INPUT", "Invalid worker ID.");
    if (!Number.isInteger(leaseMs) || leaseMs < 1 || leaseMs > MAX_PREVIEW_LEASE_MS) throw error("OS_TASK_INPUT", "Invalid lease duration.");
    now(at + leaseMs);
    return modify(root, tasks => {
        for (const row of tasks) {
            if (row.status !== "running" || row.lease.until > at) continue;
            if (activeAttempt(row).checkpoint) complete(row, at, "recovered");
            else retry(row, at, "interrupted");
        }
        const row = tasks.filter(item => item.status === "queued" && item.readyAt <= at)
            .sort((a, b) => a.priority - b.priority || a.readyAt - b.readyAt || a.createdAt - b.createdAt)[0];
        if (!row) return null;
        row.status = "running";
        history.createAttempt(row, worker, at);
        row.updatedAt = at;
        row.lease = { token: randomUUID(), until: at + leaseMs, worker };
        return row;
    });
}

function leased(root, id, token, at, operation) {
    now(at);
    return modify(root, tasks => {
        const row = tasks.find(item => item.id === id);
        if (row?.status !== "running" || row.lease?.token !== token || row.lease.until <= at) return false;
        operation(row);
        row.updatedAt = at;
        return true;
    });
}

function heartbeat(root, id, token, at = Date.now()) {
    now(at + MAX_PREVIEW_LEASE_MS);
    return leased(root, id, token, at, row => { row.lease.until = at + MAX_PREVIEW_LEASE_MS; });
}

function checkpoint(root, id, token, proof, at = Date.now()) {
    return leased(root, id, token, at, row => {
        const active = activeAttempt(row);
        if (active?.id !== proof?.attemptId || proof.digest !== history.digestManifest(row.manifest)) {
            throw error("OS_TASK_EVIDENCE_INVALID", "Worker evidence does not match the active task attempt.");
        }
        if (proof.metrics !== undefined && !history.validMetrics(proof.metrics)) throw error("OS_TASK_EVIDENCE_INVALID", "Worker measurements do not match the evidence contract.");
        active.checkpoint ??= { digest: proof.digest, at, ...(proof.metrics ? { metrics: { ...proof.metrics } } : {}) };
    });
}

function finish(root, id, token, passed, at = Date.now()) {
    if (typeof passed !== "boolean") throw error("OS_TASK_INPUT", "Invalid task outcome.");
    return leased(root, id, token, at, row => {
        if (!passed) {
            if (activeAttempt(row).checkpoint) throw error("OS_TASK_EVIDENCE_CONFLICT", "Verified evidence already exists for this attempt.");
            retry(row, at, "worker-failed");
        }
        else {
            if (!activeAttempt(row).checkpoint) throw error("OS_TASK_EVIDENCE_MISSING", "A completed task needs its verified checkpoint.");
            complete(row, at, "completed");
        }
    });
}

function control(root, id, action, at = Date.now()) {
    now(at);
    return modify(root, tasks => {
        const row = tasks.find(item => item.id === id);
        if (!row || TERMINAL.has(row.status)) return false;
        if (action === "pause" && ["queued", "running"].includes(row.status)) {
            history.closeAttempt(row, at, "paused");
            row.status = "paused";
            // The only job is a pure validation. Revoking its lease is safe at any point.
            // Count an interrupted running attempt to keep retry limits meaningful.
            if (row.attempt >= MAX_ATTEMPTS) {
                row.status = "failed";
                row.result = "max-attempts";
            }
        } else if (action === "resume" && row.status === "paused") {
            row.status = "queued";
            row.readyAt = Math.max(row.readyAt, at);
        } else if (action === "cancel") {
            if (row.review?.decision === "pending") setReviewDecision(row, "cancelled", at);
            history.closeAttempt(row, at, "cancelled");
            row.status = "cancelled";
        } else return false;
        row.lease = null;
        row.updatedAt = at;
        return true;
    });
}

function setReviewDecision(row, decision, at) {
    row.review.decision = decision;
    row.review.decidedAt = at;
    row.review.decidedBy = "local-operator";
}

function reviewTask(root, id, approved, at = Date.now()) {
    now(at);
    if (typeof approved !== "boolean") throw error("OS_TASK_INPUT", "An explicit review decision is required.");
    return modify(root, tasks => {
        const row = tasks.find(item => item.id === id);
        if (row?.status !== "blocked" || row.review?.decision !== "pending") return false;
        setReviewDecision(row, approved ? "approved" : "refused", at);
        row.status = approved ? "queued" : "cancelled";
        if (approved) row.readyAt = Math.max(row.readyAt, at);
        row.updatedAt = at;
        return true;
    });
}

function requestWake(root, id, eventId, at = Date.now()) {
    now(at);
    if (typeof eventId !== "string" || !requestPattern.test(eventId)) throw error("OS_TASK_INPUT", "Invalid wake event ID.");
    return modify(root, tasks => {
        const row = tasks.find(item => item.id === id);
        // A trusted local event may move an initial job earlier, never skip retry backoff or resume a paused job.
        if (!row || row.status !== "queued" || row.attempt !== 0 || row.readyAt <= at || row.lastWake) return false;
        row.lastWake = { id: eventId, at, reason: "operator-event" };
        row.readyAt = at;
        row.updatedAt = at;
        return true;
    });
}

function nextCheck(root) {
    let next = Infinity;
    for (const row of read(root).tasks) {
        if (row.status === "queued") next = Math.min(next, row.readyAt);
        if (row.status === "running") next = Math.min(next, row.lease.until);
    }
    return Number.isFinite(next) ? next : null;
}

function list(root) {
    return read(root).tasks.map(({ manifest, lease, ...status }) => ({ ...status, packageId: manifest.id, scope: manifest.scope, leaseUntil: lease?.until ?? null, worker: lease?.worker ?? null }));
}

module.exports = { MAX_BYTES, checkpoint, claim, control, enqueue, finish, heartbeat, list, nextCheck, read, readForDisplay, requestWake, reviewTask, verify };
