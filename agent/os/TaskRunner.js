"use strict";

const { randomUUID } = require("crypto");
const { fork } = require("child_process");
const path = require("path");
const processEnvironment = require("../config/ProcessEnvironment");
const { validate } = require("./Contracts");
const { activeAttempt, digestManifest } = require("./TaskHistory");
const queue = require("./TaskStore");

const workerPath = path.join(__dirname, "ManifestWorker.js");

function runValidation(task, start) {
    return new Promise(resolve => {
        const env = {};
        const systemRoot = process.platform === "win32" ? processEnvironment.read("SystemRoot") : undefined;
        if (systemRoot) env.SystemRoot = systemRoot;
        const child = start(workerPath, [], { cwd: __dirname, stdio: ["ignore", "ignore", "ignore", "ipc"], env, execArgv: [] });
        const attemptId = activeAttempt(task).id;
        const expected = digestManifest(task.manifest);
        const timer = setTimeout(() => {
            child.kill();
            resolve(null);
        }, 2500);
        let reply = null;
        const settle = result => { clearTimeout(timer); resolve(result); };
        child.once("error", () => settle(null));
        child.once("close", code => settle(code === 0 ? reply : null));
        child.once("message", message => {
            try {
                validate("workerReply", message);
                if (message.taskId === task.id && message.attemptId === attemptId && message.attempt === task.attempt &&
                    message.worker === task.lease.worker && message.digest === expected && message.valid === true) {
                    reply = { attemptId, digest: message.digest, ...(message.metrics ? { metrics: message.metrics } : {}) };
                }
            } catch (error) {
                if (error.code !== "OS_INVALID_CONTRACT") throw error;
                reply = null;
            }
        });
        child.send({ schemaVersion: 1, taskId: task.id, attemptId, kind: task.kind, worker: task.lease.worker,
            attempt: task.attempt, manifest: task.manifest }, error => { if (error) settle(null); });
    });
}

async function workOnce(root, { start = fork } = {}) {
    const task = queue.claim(root, { worker: `worker-${randomUUID()}` });
    if (!task) return null;
    const token = task.lease.token;
    let proof;
    try {
        proof = await runValidation(task, start);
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
