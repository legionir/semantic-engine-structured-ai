"use strict";

const { randomUUID } = require("crypto");
const { fork } = require("child_process");
const path = require("path");
const { validate } = require("./Contracts");
const queue = require("./TaskStore");

const workerPath = path.join(__dirname, "ManifestWorker.js");

function runValidation(task, start) {
    return new Promise(resolve => {
        const env = {};
        if (process.platform === "win32" && process.env.SystemRoot) env.SystemRoot = process.env.SystemRoot;
        const child = start(workerPath, [], { stdio: ["ignore", "ignore", "ignore", "ipc"], env, execArgv: [] });
        const timer = setTimeout(() => {
            child.kill();
            resolve(false);
        }, 2500);
        let reply = false;
        const settle = success => { clearTimeout(timer); resolve(success); };
        child.once("error", () => settle(false));
        child.once("close", code => settle(code === 0 && reply));
        child.once("message", message => {
            try {
                validate("workerReply", message);
                reply = message.taskId === task.id && message.attempt === task.attempt && message.worker === task.lease.worker && message.valid;
            } catch (error) {
                if (error.code !== "OS_INVALID_CONTRACT") throw error;
                reply = false;
            }
        });
        child.send({ schemaVersion: 1, taskId: task.id, kind: task.kind, worker: task.lease.worker,
            attempt: task.attempt, manifest: task.manifest }, error => { if (error) settle(false); });
    });
}

async function workOnce(root, { start = fork } = {}) {
    const task = queue.claim(root, { worker: `worker-${randomUUID()}` });
    if (!task) return null;
    let passed = false;
    try {
        passed = await runValidation(task, start);
    } finally {
        const committed = queue.finish(root, task.id, task.lease.token, passed);
        if (!committed) passed = false;
    }
    return { taskId: task.id, accepted: passed };
}

module.exports = { workOnce };
