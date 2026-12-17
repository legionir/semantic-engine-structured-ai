"use strict";

const { randomUUID } = require("node:crypto");
const { execute } = require("./ManifestWorkerAdapter");
const queue = require("./TaskStore");

async function workOnce(root, { start } = {}) {
    const task = queue.claim(root, { worker: `worker-${randomUUID()}` });
    if (!task) return null;
    const token = task.lease.token;
    let proof;
    try {
        proof = await execute(task, () => queue.heartbeat(root, task.id, token), start);
    } catch (error) {
        queue.finish(root, task.id, token, false);
        throw error;
    }
    if (!proof) {
        queue.finish(root, task.id, token, false);
        return { taskId: task.id, accepted: false };
    }
    // Commit accepted evidence first. If this controller stops before finalizing,
    // a later invocation resolves the same pure validation at lease expiry.
    const recorded = queue.checkpoint(root, task.id, token, proof);
    return { taskId: task.id, accepted: recorded && queue.finish(root, task.id, token, true) };
}

module.exports = { workOnce };
