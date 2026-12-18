"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { performance } = require("node:perf_hooks");
const AtomicFile = require("../persistence/AtomicFile");
const BestEffort = require("../runtime/BestEffort");
const { requireReady } = require("./StoreGuard");

const FILE = "worker-observation.json";
const INTERVAL_MS = 15_000;
const FRESH_MS = 45_000;
const MAX_BYTES = 256;
const safeTime = value => Number.isSafeInteger(value) && value >= 0;
const unavailable = () => ({ state: "unavailable", lastCheckedAt: null });

function validSlots(slots) {
    return slots && Object.keys(slots).length === 3 && [slots.configured, slots.inUse, slots.peakObserved].every(Number.isSafeInteger) &&
        slots.configured >= 1 && slots.configured <= 4 && slots.inUse >= 0 &&
        slots.inUse <= slots.peakObserved && slots.peakObserved <= slots.configured;
}

// One bounded observation per queue, without process identity. Multiple
// daemons can replace it with their last successful queue check. Stopping one
// daemon must not erase another daemon's observation. This is never a lease.
function observeWorker(root, { wall = Date.now, monotonic = () => performance.now(), onError = () => {} } = {}) {
    let lastAttempt = -Infinity;
    let warned = false;
    return slots => {
        const elapsed = monotonic();
        if (!Number.isFinite(elapsed) || elapsed - lastAttempt < INTERVAL_MS) return;
        lastAttempt = elapsed;
        try {
            const lastCheckedAt = wall();
            if (!safeTime(lastCheckedAt) || (slots !== undefined && !validSlots(slots))) throw new Error("Invalid Worker observation.");
            requireReady(root);
            const snapshot = slots === undefined ? { schemaVersion: 1, lastCheckedAt } : { schemaVersion: 2, lastCheckedAt, slots };
            AtomicFile.writeFile(path.join(root, FILE), `${JSON.stringify(snapshot)}\n`, { mode: 0o600 });
            warned = false;
        } catch {
            // Observation failures must not affect the queue or a Worker attempt.
            if (!warned) { warned = true; onError(); }
        }
    };
}

async function readWorkerObservation(root, asOf) {
    let source;
    try {
        const name = path.join(root, FILE);
        const listed = await fs.promises.lstat(name);
        if (!listed.isFile() || listed.size > MAX_BYTES || (process.platform !== "win32" && (listed.mode & 0o077))) return unavailable();
        source = await fs.promises.open(name, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0));
        const details = await source.stat();
        if (!details.isFile() || details.dev !== listed.dev || details.ino !== listed.ino || details.size !== listed.size ||
            (process.platform !== "win32" && (details.mode & 0o077))) return unavailable();
        const bytes = Buffer.alloc(details.size + 1);
        let length = 0;
        while (length < bytes.length) {
            const { bytesRead } = await source.read(bytes, length, bytes.length - length, length);
            if (!bytesRead) break;
            length += bytesRead;
        }
        if (length !== details.size) return unavailable();
        const row = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, length)));
        const now = asOf ?? Date.now();
        if (!safeTime(now) || !row || !safeTime(row.lastCheckedAt) || row.lastCheckedAt > now) return unavailable();
        const measured = row.schemaVersion === 2 && Object.keys(row).length === 3 && validSlots(row.slots);
        const timestampOnly = row.schemaVersion === 1 && Object.keys(row).length === 2;
        if (!measured && !timestampOnly) return unavailable();
        return { state: now - row.lastCheckedAt <= FRESH_MS ? "recent" : "stale", lastCheckedAt: row.lastCheckedAt,
            ...(measured ? { slots: row.slots } : {}) };
    } catch (error) {
        return error.code === "ENOENT" ? { state: "not-reported", lastCheckedAt: null } : unavailable();
    } finally { if (source) await BestEffort.settle(source.close()); }
}

module.exports = { observeWorker, readWorkerObservation };
