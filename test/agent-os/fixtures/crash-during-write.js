"use strict";

// Subprocess-only fault fixture. Pause an actual private test-store write on
// either side of the atomic rename so the parent can observe an abrupt exit.
const fs = require("node:fs");
const path = require("node:path");
const queue = require("../../../agent/os/TaskStore");

const [, , directory, at, taskId] = process.argv;
const target = path.join(directory, "tasks.json");
const rename = fs.renameSync.bind(fs);
fs.renameSync = (from, to) => {
    if (to !== target) return rename(from, to);
    if (at === "after") rename(from, to);
    fs.writeSync(1, "transaction checkpoint\n");
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10000);
    throw new Error("The recovery fixture did not stop the writer.");
};
if (taskId) queue.control(directory, taskId, "pause", 20);
else queue.enqueue(directory, require("../../../docs/agent-os/example-card.json"), { at: 20, requestId: "atomic-retry-fixture" });
