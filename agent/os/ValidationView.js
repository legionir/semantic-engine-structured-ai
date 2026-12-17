"use strict";

const { readForDisplay } = require("./TaskStore");

function view(row) {
    const last = row.attempts.at(-1);
    return {
        id: row.id, packageId: row.manifest.id, status: row.status, updatedAt: row.updatedAt,
        readyAt: row.status === "queued" ? row.readyAt : null,
        leaseUntil: row.status === "running" ? row.lease.until : null,
        reviewRequired: row.status === "blocked" && row.review?.decision === "pending",
        attempts: row.attempt,
        lastAttempt: last ? { id: last.id, worker: last.worker, outcome: last.outcome,
            hasCheckpoint: Boolean(last.checkpoint), metrics: last.checkpoint?.metrics ?? null } : null
    };
}

async function snapshot(root) {
    const { tasks } = await readForDisplay(root);
    const system = tasks.filter(row => row.manifest.scope.kind === "system");
    const counts = { queued: 0, running: 0, blocked: 0, paused: 0, completed: 0, failed: 0, cancelled: 0 };
    for (const row of system) counts[row.status]++;
    system.sort((a, b) => b.updatedAt - a.updatedAt || b.createdAt - a.createdAt || a.id.localeCompare(b.id, "en-US"));
    return { schemaVersion: 1, kind: "manifest-validation", counts, tasks: system.slice(0, 10).map(view), truncated: system.length > 10 };
}

module.exports = { snapshot };
