"use strict";

const queue = require("../../../agent/os/TaskStore");
const [root, worker] = process.argv.slice(2);

process.on("message", ({ at }) => {
    try {
        const task = queue.claim(root, { at, worker, leaseMs: 100 });
        process.send({ claimed: task?.id ?? null });
    } catch (error) {
        if (error.code !== "RUN_LOCKED") throw error;
        process.send({ claimed: null, busy: true });
    }
});
