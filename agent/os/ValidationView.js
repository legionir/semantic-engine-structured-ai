"use strict";

const { readForDisplay } = require("./TaskStore");
const { readWorkerObservation } = require("./WorkerObservation");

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

function latest(rows) {
    return rows.sort((a, b) => b.updatedAt - a.updatedAt || b.createdAt - a.createdAt || a.id.localeCompare(b.id, "en-US"));
}

async function snapshot(root) {
    const { tasks } = await readForDisplay(root);
    const system = tasks.filter(row => row.manifest.scope.kind === "system");
    const counts = { queued: 0, running: 0, blocked: 0, paused: 0, completed: 0, failed: 0, cancelled: 0 };
    for (const row of system) counts[row.status]++;
    return { schemaVersion: 1, kind: "manifest-validation", counts, tasks: latest(system).slice(0, 10).map(view),
        truncated: system.length > 10, daemonObservation: await readWorkerObservation(root) };
}

async function snapshotProject(root, projectId) {
    const { tasks } = await readForDisplay(root);
    const exact = tasks.filter(row => row.manifest.scope.kind === "project" && row.manifest.scope.id === projectId);
    return {
        schemaVersion: 1, project_id: projectId, kind: "manifest-validation",
        tasks: latest(exact).slice(0, 10).map(row => ({
            task_id: row.id,
            package_id: row.manifest.id,
            status: row.status,
            updated_at: row.updatedAt,
            checkpoint_recorded: row.attempts.at(-1)?.checkpoint != null,
            last_attempt_id: row.attempts.at(-1)?.id ?? null,
            review: row.review ? { decision: row.review.decision, at: row.review.decidedAt ?? row.review.requestedAt } : null
        })),
        truncated: exact.length > 10
    };
}

module.exports = { snapshot, snapshotProject };
