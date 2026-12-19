"use strict";

const fs = require("fs");
const path = require("path");
const { randomUUID } = require("crypto");
const { ContractError, validate } = require("./Contracts");
const AtomicFile = require("../persistence/AtomicFile");
const RunLock = require("../persistence/RunLock");
const history = require("./TaskHistory");
const { recordAssignment, validAssignments } = require("./TaskAssignments");
const { validSessionRef } = require("./TaskSessionRef");
const { recordControl, validControlAudit } = require("./TaskControlAudit");
const { updateEvents, validEvents } = require("./ValidationEvents");
const { exactValidationView, validValidationView } = require("./ValidationCompletionView");
const scopedReview = require("./ScopedValidationReview");
const wakes = require("./QueueWake");
const { requireReady, requireReadyAsync } = require("./StoreGuard");

const MAX_BYTES = 1024 * 1024;
const MAX_TASKS = 200;
const SCHEMA_VERSION = 3;
const { validTime, activeAttempt, requestPattern } = history;
const MAX_PREVIEW_LEASE_MS = 10_000;
const MIN_RETRY_BACKOFF_MS = 100;
const MAX_RETRY_BACKOFF_MS = 10_000;
const DEFAULT_RETRY = Object.freeze({ maxAttempts: 4, baseMs: 500, maxMs: 2000 });
const TERMINAL = new Set(["completed", "failed", "cancelled"]);
const STATES = new Set(["queued", "running", "paused", "blocked", ...TERMINAL]);
const safeId = /^[a-z][a-z0-9-]{0,63}$/;
const linkedRequest = /^pvalrun1\.[a-f0-9]{64}(?![\s\S])/;
const runtimeRunId = /^run-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z(?:-r[1-9]\d{0,9})?(?![\s\S])/;
const resultCodes = new Set(["manifest-valid", "interrupted", "worker-failed", "max-attempts"]);

function validRunBinding(row) {
    // Older stores allowed arbitrary request IDs. Only an explicit binding
    // opts into these constraints; existing rows never acquire a Run ID.
    const hasSession = Object.hasOwn(row, "sessionRef");
    if (!Object.hasOwn(row, "runId")) return !hasSession;
    return (!hasSession || validSessionRef(row.sessionRef)) && row.manifest.scope.kind === "project" && typeof row.requestId === "string" && linkedRequest.test(row.requestId) &&
        typeof row.runId === "string" && runtimeRunId.test(row.runId);
}

function error(code, message) { return new ContractError(code, message); }
function corrupt() { return error("OS_TASK_STORE_INVALID", "The task store is invalid; it was not modified."); }
function now(time) {
    if (!validTime(time)) throw error("OS_TASK_INPUT", "Invalid task time.");
    return time;
}

function validRetry(policy) {
    if (!policy || typeof policy !== "object" || Object.keys(policy).length !== 3 ||
        !["maxAttempts", "baseMs", "maxMs"].every(key => Object.hasOwn(policy, key))) return false;
    const { maxAttempts, baseMs, maxMs } = policy;
    return Number.isInteger(maxAttempts) && maxAttempts >= 1 && maxAttempts <= DEFAULT_RETRY.maxAttempts &&
        Number.isInteger(baseMs) && baseMs >= MIN_RETRY_BACKOFF_MS && Number.isInteger(maxMs) && maxMs >= baseMs && maxMs <= MAX_RETRY_BACKOFF_MS;
}

function retryOptions(options = {}) {
    const policy = { ...DEFAULT_RETRY, ...options };
    if (!options || typeof options !== "object" || Array.isArray(options) || !validRetry(policy)) {
        throw error("OS_TASK_INPUT", "Invalid retry policy.");
    }
    return policy;
}

const empty = () => ({ schemaVersion: SCHEMA_VERSION, tasks: [] });

function verify(state) {
    if (![1, 2, SCHEMA_VERSION].includes(state?.schemaVersion) || !Array.isArray(state.tasks) || state.tasks.length > MAX_TASKS) throw corrupt();
    if (state.schemaVersion !== SCHEMA_VERSION) {
        const rows = state.schemaVersion === 1 ? state.tasks.map(history.migrateRow) : state.tasks;
        state = { schemaVersion: SCHEMA_VERSION, tasks: rows.map(row => ({ ...row, retryPolicy: { ...DEFAULT_RETRY } })) };
    }
    const ids = new Set();
    const requestIds = new Set();
    for (const row of state.tasks) {
        if (!row || !/^[a-f0-9-]{36}$/.test(row.id) || ids.has(row.id) || !STATES.has(row.status) ||
            !validTime(row.createdAt) || !validTime(row.readyAt) || !validTime(row.updatedAt) ||
            !validRetry(row.retryPolicy) || !Number.isInteger(row.attempt) || row.attempt < 0 || row.attempt > row.retryPolicy.maxAttempts ||
            (["queued", "paused"].includes(row.status) && row.attempt >= row.retryPolicy.maxAttempts) ||
            (row.result !== null && !resultCodes.has(row.result))) throw corrupt();
        ids.add(row.id);
        if (row.kind !== "validate-manifest") throw corrupt();
        validate("manifest", row.manifest);
        if (row.status === "running") {
            if (!row.lease || row.attempt < 1 || !/^[a-f0-9-]{36}$/.test(row.lease.token) || !validTime(row.lease.until) || typeof row.lease.worker !== "string" || !safeId.test(row.lease.worker)) throw corrupt();
        } else if (row.lease !== null) throw corrupt();
        if (row.status === "completed" && row.result !== "manifest-valid") throw corrupt();
        if (!validRunBinding(row) || !history.validHistory(row) || !validAssignments(row) || !validControlAudit(row) || !validEvents(row) ||
            !validValidationView(row) || (row.requestId && requestIds.has(row.requestId))) throw corrupt();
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
        if (err.code === "ENOENT") return empty();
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
    catch (error) { if (error.code === "ENOENT") return empty(); throw error; }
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
    const { at = Date.now(), readyAt = at, priority = 1, requestId = null, holdForReview = false, runId, sessionRef } = options;
    const retryPolicy = retryOptions(options.retryPolicy);
    const requestedReadyAt = options.readyAt ?? null;
    const manifest = structuredClone(validate("manifest", input));
    if (typeof holdForReview !== "boolean" || !Number.isInteger(priority) || priority < 0 || priority > 3 ||
        (requestId !== null && (typeof requestId !== "string" || !requestPattern.test(requestId)))) throw error("OS_TASK_INPUT", "Invalid submission options.");
    const review = holdForReview ? { requestedAt: at, requestedBy: "local-operator", capability: "validate-manifest",
        reason: "validation-review", decision: "pending", decidedAt: null, decidedBy: null } : null;
    const row = { id: randomUUID(), kind: "validate-manifest", manifest, status: review ? "blocked" : "queued", createdAt: now(at),
        updatedAt: at, readyAt: now(readyAt), result: null, attempt: 0, lease: null, attempts: [], priorAttemptCount: 0, priority, requestId, requestedReadyAt, lastWake: null, review, retryPolicy,
        ...(runId === undefined ? {} : { runId, validationEvents: [] }),
        ...(sessionRef === undefined ? {} : { sessionRef: structuredClone(sessionRef) }) };
    if (!validRunBinding(row)) throw error("OS_TASK_INPUT", "Invalid validation Run binding.");
    updateEvents(row);
    return modify(root, tasks => {
        const existing = requestId && tasks.find(item => item.requestId === requestId);
        if (existing) {
            const sameRetry = Object.keys(DEFAULT_RETRY).every(key => existing.retryPolicy[key] === retryPolicy[key]);
            const sameSession = (!existing.sessionRef && !row.sessionRef) || (Boolean(existing.sessionRef && row.sessionRef) &&
                existing.sessionRef.sessionId === row.sessionRef.sessionId && existing.sessionRef.turnId === row.sessionRef.turnId);
            if (!sameSession || existing.runId !== runId || history.digestManifest(existing.manifest) !== history.digestManifest(manifest) || existing.priority !== priority || existing.requestedReadyAt !== requestedReadyAt || Boolean(existing.review) !== holdForReview || !sameRetry) {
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
    const { maxAttempts, baseMs, maxMs } = row.retryPolicy;
    if (row.attempt >= maxAttempts) {
        row.status = "failed";
        row.result = "max-attempts";
    } else {
        row.status = "queued";
        row.result = reason;
        row.readyAt = now(at + Math.min(maxMs, baseMs * 2 ** (row.attempt - 1)));
    }
}

function complete(row, at, outcome) {
    history.closeAttempt(row, at, outcome);
    row.lease = null;
    row.status = "completed";
    row.result = "manifest-valid";
    row.updatedAt = at;
    updateEvents(row);
}

function claim(root, { at: requestedAt, leaseMs = MAX_PREVIEW_LEASE_MS, worker } = {}) {
    if (requestedAt !== undefined) now(requestedAt);
    if (typeof worker !== "string" || !safeId.test(worker)) throw error("OS_TASK_INPUT", "Invalid worker ID.");
    if (!Number.isInteger(leaseMs) || leaseMs < 1 || leaseMs > MAX_PREVIEW_LEASE_MS) throw error("OS_TASK_INPUT", "Invalid lease duration.");
    return modify(root, tasks => {
        const at = now(requestedAt === undefined ? Date.now() : requestedAt);
        now(at + leaseMs);
        for (const row of tasks) {
            if (row.status !== "running" || row.lease.until > at) continue;
            if (activeAttempt(row).checkpoint) complete(row, at, "recovered");
            else retry(row, at, "interrupted");
        }
        const row = tasks.filter(item => item.status === "queued" && item.readyAt <= at)
            .sort((a, b) => a.priority - b.priority || a.readyAt - b.readyAt || a.createdAt - b.createdAt)[0];
        if (!row) return null;
        row.status = "running";
        recordAssignment(row, history.createAttempt(row, worker, at));
        row.updatedAt = at;
        row.lease = { token: randomUUID(), until: at + leaseMs, worker };
        return row;
    });
}

function leased(root, id, token, requestedAt, operation) {
    if (requestedAt !== undefined) now(requestedAt);
    return modify(root, tasks => {
        const at = now(requestedAt === undefined ? Date.now() : requestedAt);
        const row = tasks.find(item => item.id === id);
        if (row?.status !== "running" || row.lease?.token !== token || row.lease.until <= at) return false;
        operation(row, at);
        row.updatedAt = at;
        return true;
    });
}

function heartbeat(root, id, token, at) {
    return leased(root, id, token, at, (row, time) => {
        row.lease.until = Math.max(row.lease.until, now(time + MAX_PREVIEW_LEASE_MS));
    });
}

function checkpoint(root, id, token, proof, at) {
    return leased(root, id, token, at, (row, time) => {
        const active = activeAttempt(row);
        if (active?.id !== proof?.attemptId || proof.digest !== history.digestManifest(row.manifest)) {
            throw error("OS_TASK_EVIDENCE_INVALID", "Worker evidence does not match the active task attempt.");
        }
        if (proof.metrics !== undefined && !history.validMetrics(proof.metrics)) throw error("OS_TASK_EVIDENCE_INVALID", "Worker measurements do not match the evidence contract.");
        if (!active.checkpoint) {
            active.checkpoint = history.evidenceFor(row, active, proof, time);
            updateEvents(row);
        }
    });
}

function finish(root, id, token, passed, at) {
    if (typeof passed !== "boolean") throw error("OS_TASK_INPUT", "Invalid task outcome.");
    return leased(root, id, token, at, (row, time) => {
        if (!passed) {
            if (activeAttempt(row).checkpoint) throw error("OS_TASK_EVIDENCE_CONFLICT", "Verified evidence already exists for this attempt.");
            retry(row, time, "worker-failed");
        }
        else {
            if (!activeAttempt(row).checkpoint) throw error("OS_TASK_EVIDENCE_MISSING", "A completed task needs its verified checkpoint.");
            complete(row, time, "completed");
        }
    });
}

function control(root, id, action, at = Date.now()) {
    now(at);
    return modify(root, tasks => {
        const row = tasks.find(item => item.id === id);
        if (!row || TERMINAL.has(row.status)) return false;
        const from = row.status;
        const attemptId = activeAttempt(row)?.id ?? null;
        if (action === "pause" && ["queued", "running"].includes(row.status)) {
            history.closeAttempt(row, at, "paused");
            row.status = "paused";
            // The only job is a pure validation. Revoking its lease is safe at any point.
            // Count an interrupted running attempt to keep retry limits meaningful.
            if (row.attempt >= row.retryPolicy.maxAttempts) {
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
        recordControl(row, action, from, attemptId, at);
        return true;
    });
}

function setReviewDecision(row, decision, at) {
    row.review.decision = decision;
    row.review.decidedAt = at;
    row.review.decidedBy = "local-operator";
}

function commitReview(row, approved, at) {
    setReviewDecision(row, approved ? "approved" : "refused", at);
    row.status = approved ? "queued" : "cancelled";
    if (approved) row.readyAt = Math.max(row.readyAt, at);
    row.updatedAt = at;
    return true;
}

function reviewTask(root, id, approved, at = Date.now()) {
    now(at);
    if (typeof approved !== "boolean") throw error("OS_TASK_INPUT", "An explicit review decision is required.");
    return modify(root, tasks => {
        const row = tasks.find(item => item.id === id);
        if (row?.status !== "blocked" || row.review?.decision !== "pending" || scopedReview.needsExactReview(row)) return false;
        return commitReview(row, approved, at);
    });
}

// These unmounted methods do not authenticate a reviewer. ApprovalManager
// modes, gateway cache answers and agent or project tokens are not authority.
function prepareExactReview(root, target) {
    if (!scopedReview.validTarget(target)) return null;
    const rows = read(root).tasks;
    const row = rows.find(item => item.id === target.taskId);
    return row ? scopedReview.pendingReview(row, target, scopedReview.directoryStamp(root)) : null;
}

function decideExactReview(root, input, at = Date.now()) {
    if (!scopedReview.validDecision(input)) return false;
    now(at);
    const { target, fingerprint, decision } = input;
    if (prepareExactReview(root, target)?.fingerprint !== fingerprint) return false;
    return modify(root, tasks => {
        const row = tasks.find(item => item.id === target.taskId);
        const current = scopedReview.pendingReview(row, target, scopedReview.directoryStamp(root));
        if (current?.fingerprint !== fingerprint || at < current.requestedAt || at < row.updatedAt) return false;
        return commitReview(row, decision === "approve", at);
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

// Explicit unmounted observer only. No callback, nudge, wake or external
// delivery happens here. Revalidate the exact committed event under lock.
function recordValidationView(root, target, at = Date.now()) {
    if (!target || Object.getPrototypeOf(target) !== Object.prototype || Object.keys(target).length !== 4 ||
        !["taskId", "projectId", "runId", "eventId"].every(key => Object.hasOwn(target, key) && typeof target[key] === "string") ||
        !/^[a-f0-9-]{36}(?![\s\S])/.test(target.taskId) || !runtimeRunId.test(target.runId) || !/^valevt1\.[a-f0-9]{64}(?![\s\S])/.test(target.eventId)) return null;
    now(at);
    const find = rows => rows.find(row => row.id === target.taskId && row.status === "completed" && row.runId === target.runId &&
        row.manifest.scope.id === target.projectId && row.validationEvents?.at(-1)?.id === target.eventId);
    if (!find(read(root).tasks)) return null;
    return modify(root, rows => {
        const item = find(rows);
        return item ? exactValidationView(item, target, at) : null;
    });
}

function nextWake(root) { return wakes.nextWake(read(root).tasks); }
function nextCheck(root) { return nextWake(root).at; }

function list(root) {
    return read(root).tasks.map(({ manifest, lease, controlAudit, validationEvents, validationView, assignmentHistory, sessionRef, ...status }) => ({ ...status, packageId: manifest.id, scope: manifest.scope, leaseUntil: lease?.until ?? null, worker: lease?.worker ?? null }));
}

module.exports = { MAX_BYTES, SCHEMA_VERSION, checkpoint, claim, control, decideExactReview, empty, enqueue, finish, heartbeat, list, nextWake, nextCheck, prepareExactReview, read, readForDisplay, recordValidationView, requestWake, reviewTask, verify };
