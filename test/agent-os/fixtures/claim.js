"use strict";

const queue = require("../../../agent/os/TaskStore");
const { activeAttempt, digestManifest } = require("../../../agent/os/TaskHistory");
let task;
const [root, worker] = process.argv.slice(2);

process.on("message", ({ at, validate = false }) => {
    try {
        if (validate && task) {
            const recorded = queue.checkpoint(root, task.id, task.lease.token, {
                attemptId: activeAttempt(task).id, digest: digestManifest(task.manifest)
            }, at);
            process.send({ recorded });
            return;
        }
        task = queue.claim(root, { at, worker, leaseMs: 100 });
        process.send({ claimed: task?.id ?? null });
    } catch (error) {
        if (error.code !== "RUN_LOCKED") throw error;
        process.send({ claimed: null, busy: true });
    }
});
