"use strict";

const fs = require("fs");
const catalog = require("./PlatformStore");
const tasks = require("./TaskStore");
const RunLock = require("../persistence/RunLock");

function diagnostic(root) {
    const exists = fs.existsSync(root);
    const packages = catalog.read(root);
    const queue = tasks.read(root);
    return {
        schemaVersion: 1,
        platform: process.platform,
        node: process.versions.node,
        catalog: { schemaVersion: packages.schemaVersion, entries: packages.packages.length },
        queue: { schemaVersion: queue.schemaVersion, entries: queue.tasks.length, running: queue.tasks.filter(row => row.status === "running").length },
        rootExists: exists,
        lockPresent: exists && RunLock.read(root) !== null,
        worker: "one-shot-manifest-validation"
    };
}

module.exports = { diagnostic };
