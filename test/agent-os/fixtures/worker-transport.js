"use strict";

const { createHash } = require("node:crypto");
const { getHeapStatistics } = require("node:v8");
const scenario = process.argv[2];

process.once("message", input => {
    // Fixture-only guard: the controller's normal environment stays outside IPC.
    if (process.env.AGENT_OS_WORKER_PRIVATE_FIXTURE ||
        Object.keys(input).sort().join(",") !== "attempt,attemptId,kind,manifest,schemaVersion,taskId,worker") process.exit(9);
    if (scenario === "heap-limits") {
        const heap = getHeapStatistics().heap_size_limit / 2 ** 20;
        if (process.env.NODE_OPTIONS || heap < 64 || heap > 96 || Buffer.byteLength(input.manifest.view.body) !== 8000) process.exit(10);
    }
    if (scenario === "disconnect") {
        process.disconnect();
        setInterval(() => {}, 1000);
        return;
    }
    const { schemaVersion, taskId, attemptId, attempt, worker, manifest } = input;
    const reply = { schemaVersion, taskId, attemptId, attempt, worker, valid: true,
        digest: createHash("sha256").update(JSON.stringify(manifest)).digest("hex") };
    if (scenario === "mismatch") reply.attemptId = "other-attempt-fixture";
    process.send(reply, error => {
        if (error) process.exit(5);
        if (scenario === "gated-close") {
            // Hold the accepted reply's process exit until the outside test
            // places the pause or cancel exactly in the completion window.
            process.once("message", () => process.disconnect());
        } else if (scenario === "duplicate") {
            process.send(reply, () => process.disconnect());
        } else {
            process.disconnect();
        }
        // Deliberately remain alive after disconnect for the deadline fixture.
        if (scenario === "deadline") setInterval(() => {}, 1000);
    });
});
