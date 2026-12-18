"use strict";

const { randomUUID } = require("node:crypto");
const { execute, launchOptions } = require("./ManifestWorkerAdapter");
const { activeAttempt } = require("./TaskHistory");
const queue = require("./TaskStore");

function observedOutcome(root, task, accepted) {
    const attemptId = activeAttempt(task).id;
    const row = queue.read(root).tasks.find(candidate => candidate.id === task.id);
    const attempt = row?.attempts.find(candidate => candidate.id === attemptId);
    // A later claim may already have moved the task. Report this attempt's
    // durable outcome separately from the enclosing task's observed state.
    return { taskId: task.id, accepted, attemptId, outcome: attempt?.outcome ?? null, taskStatus: row?.status ?? null,
        ...(task.runId ? { projectId: task.manifest.scope.id, runId: task.runId, correlationId: task.requestId } : {}) };
}

async function workOnce(root, { start, includeOutcome = false, onClaim } = {}) {
    const launch = launchOptions(); // A required but unavailable limiter must not consume an attempt.
    const task = queue.claim(root, { worker: `worker-${randomUUID()}` });
    if (!task) return null;
    const token = task.lease.token;
    let proof;
    try {
        onClaim?.();
        proof = await execute(task, () => queue.heartbeat(root, task.id, token), start, launch);
    } catch (error) {
        queue.finish(root, task.id, token, false);
        throw error;
    }
    let accepted = false;
    if (!proof) queue.finish(root, task.id, token, false);
    else {
        // If the controller stops between these writes, the next Worker can
        // finalize the same pure validation from proof after lease expiry.
        const recorded = queue.checkpoint(root, task.id, token, proof);
        accepted = recorded && queue.finish(root, task.id, token, true);
    }
    return includeOutcome ? observedOutcome(root, task, accepted) : { taskId: task.id, accepted };
}

module.exports = { workOnce };
