"use strict";

const { validate } = require("./Contracts");
const { digestManifest } = require("./TaskHistory");

if (typeof process.send === "function") {
    process.once("message", input => {
        try {
            const { schemaVersion, taskId, attemptId, attempt, worker, manifest } = validate("workerRequest", input);
            const clock = process.hrtime.bigint();
            const startCpu = process.cpuUsage();
            validate("manifest", manifest);
            const digest = digestManifest(manifest);
            const usage = process.cpuUsage(startCpu);
            const metrics = { validationMicros: Number((process.hrtime.bigint() - clock) / 1000n), cpuMicros: usage.user + usage.system,
                rssBytes: process.memoryUsage().rss };
            process.send({ schemaVersion, taskId, attemptId, attempt, worker, valid: true, digest, metrics }, error => {
                if (error) process.exitCode = 1;
                if (process.connected) process.disconnect();
            });
        } catch (error) {
            if (process.connected) process.disconnect();
            console.error(error.code || "OS_WORKER_ERROR");
            process.exitCode = 1;
        }
    });
}
