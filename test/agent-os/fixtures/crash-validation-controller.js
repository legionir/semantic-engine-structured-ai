"use strict";

const fs = require("node:fs");
const queue = require("../../../agent/os/TaskStore");
const { workOnce } = require("../../../agent/os/TaskRunner");
const [root, phase] = process.argv.slice(2);
Date.now = () => 100;

function cut() {
    fs.writeSync(1, `${phase}\n`);
    // The outside test controller kills this process at the verified boundary.
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 15_000);
    throw new Error("Fixture was not stopped at the crash boundary");
}

if (phase === "after-checkpoint") {
    const checkpoint = queue.checkpoint;
    queue.checkpoint = (...args) => {
        if (!checkpoint(...args)) throw new Error("Worker did not checkpoint verified evidence");
        cut();
    };
}
workOnce(root, phase === "after-claim" ? { start: cut } : undefined).catch(error => {
    console.error(error);
    process.exitCode = 1;
});
