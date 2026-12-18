"use strict";

const fs = require("fs");
const catalog = require("./PlatformStore");
const tasks = require("./TaskStore");
const notes = require("./Notes");
const RunLock = require("../persistence/RunLock");
const { limits } = require("./ManifestWorkerAdapter");
const { daemonParallelism } = require("./WorkerDaemon");
const { workerResourcePolicy } = require("./WorkerKernelLimits");

function diagnostic(root) {
    const exists = fs.existsSync(root);
    const packages = catalog.read(root);
    const queue = tasks.read(root);
    const note = notes.read(root);
    return {
        schemaVersion: 1,
        platform: process.platform,
        node: process.versions.node,
        catalog: { schemaVersion: packages.schemaVersion, entries: packages.packages.length },
        queue: { schemaVersion: queue.schemaVersion, entries: queue.tasks.length, running: queue.tasks.filter(row => row.status === "running").length },
        notes: { schemaVersion: note.schemaVersion, hasSavedNote: note.revision > 0 },
        rootExists: exists,
        lockPresent: exists && RunLock.read(root) !== null,
        worker: "one-shot-manifest-validation",
        workerLimits: limits,
        workerResourcePolicy: workerResourcePolicy(),
        workerDaemonParallelism: daemonParallelism()
    };
}

module.exports = { diagnostic };
