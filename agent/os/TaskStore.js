"use strict";

const fs = require("fs");
const path = require("path");
const { randomUUID } = require("crypto");
const { ContractError, validate } = require("./Contracts");
const AtomicFile = require("../persistence/AtomicFile");
const RunLock = require("../persistence/RunLock");

const MAX_BYTES = 1024 * 1024;
const MAX_TASKS = 200;
const MAX_ATTEMPTS = 4;
const DEFAULT_LEASE_MS = 10_000;
const RETRY_MS = 500;
const TERMINAL = new Set(["completed", "failed", "cancelled"]);
const STATES = new Set(["queued", "running", "paused", ...TERMINAL]);
const safeId = /^[a-z][a-z0-9-]{0,63}$/;
const resultCodes = new Set(["manifest-valid", "interrupted", "worker-failed", "max-attempts"]);

function error(code, message) { return new ContractError(code, message); }
function corrupt() { return error("OS_TASK_STORE_INVALID", "The task store is invalid; it was not modified."); }
function validTime(time) { return Number.isSafeInteger(time) && time >= 0 && time < Number.MAX_SAFE_INTEGER - 30_000; }
function now(time) {
    if (!validTime(time)) throw error("OS_TASK_INPUT", "Invalid task time.");
    return time;
}

function verify(state) {
    if (state?.schemaVersion !== 1 || !Array.isArray(state.tasks) || state.tasks.length > MAX_TASKS) throw corrupt();
    const ids = new Set();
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
    }
    return state;
}

function read(root) {
    let fd;
    try {
        fd = fs.openSync(path.join(root, "tasks.json"), "r");
    } catch (err) {
        if (err.code === "ENOENT") return { schemaVersion: 1, tasks: [] };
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
    try {
        return verify(JSON.parse(text));
    } catch (err) {
        if (err instanceof SyntaxError) throw corrupt();
        throw err;
    }
}

function modify(root, operation) {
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

function enqueue(root, input, { at = Date.now(), readyAt = at } = {}) {
    const manifest = structuredClone(validate("manifest", input));
    const row = { id: randomUUID(), kind: "validate-manifest", manifest, status: "queued", createdAt: now(at),
        updatedAt: at, readyAt: now(readyAt), result: null, attempt: 0, lease: null };
    return modify(root, tasks => {
        if (tasks.length >= MAX_TASKS) throw error("OS_TASK_STORE_FULL", "The task store reached its limit.");
        tasks.push(row);
        return row.id;
    });
}

function retry(row, at, reason) {
    row.lease = null;
    row.updatedAt = at;
    if (row.attempt >= MAX_ATTEMPTS) {
        row.status = "failed";
        row.result = "max-attempts";
    } else {
        row.status = "queued";
        row.result = reason;
        row.readyAt = at + RETRY_MS * 2 ** (row.attempt - 1);
    }
}

function claim(root, { at = Date.now(), leaseMs = DEFAULT_LEASE_MS, worker } = {}) {
    now(at);
    if (typeof worker !== "string" || !safeId.test(worker)) throw error("OS_TASK_INPUT", "Invalid worker ID.");
    if (!Number.isInteger(leaseMs) || leaseMs < 1 || leaseMs > 10_000) throw error("OS_TASK_INPUT", "Invalid lease duration.");
    now(at + leaseMs);
    return modify(root, tasks => {
        for (const row of tasks) if (row.status === "running" && row.lease.until <= at) retry(row, at, "interrupted");
        const row = tasks.find(item => item.status === "queued" && item.readyAt <= at);
        if (!row) return null;
        row.status = "running";
        row.attempt++;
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
    now(at + DEFAULT_LEASE_MS);
    return leased(root, id, token, at, row => { row.lease.until = at + DEFAULT_LEASE_MS; });
}

function finish(root, id, token, passed, at = Date.now()) {
    if (typeof passed !== "boolean") throw error("OS_TASK_INPUT", "Invalid task outcome.");
    return leased(root, id, token, at, row => {
        if (!passed) retry(row, at, "worker-failed");
        else {
            row.lease = null;
            row.status = "completed";
            row.result = "manifest-valid";
        }
    });
}

function control(root, id, action, at = Date.now()) {
    now(at);
    return modify(root, tasks => {
        const row = tasks.find(item => item.id === id);
        if (!row || TERMINAL.has(row.status)) return false;
        if (action === "pause" && ["queued", "running"].includes(row.status)) {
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
        } else if (action === "cancel") row.status = "cancelled";
        else return false;
        row.lease = null;
        row.updatedAt = at;
        return true;
    });
}

function list(root) {
    return read(root).tasks.map(({ manifest, lease, ...status }) => ({ ...status, packageId: manifest.id, leaseUntil: lease?.until ?? null, worker: lease?.worker ?? null }));
}

module.exports = { claim, control, enqueue, finish, heartbeat, list, read, verify };
