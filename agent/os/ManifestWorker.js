"use strict";

const { validate } = require("./Contracts");

if (typeof process.send === "function") {
    process.once("message", input => {
        try {
            const { schemaVersion, taskId, attempt, worker, manifest } = validate("workerRequest", input);
            validate("manifest", manifest);
            process.send({ schemaVersion, taskId, attempt, worker, valid: true }, error => {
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
