"use strict";

const fs = require("node:fs");
const { createHash } = require("node:crypto");
const { getHeapStatistics } = require("node:v8");

process.once("message", input => {
    const report = fs.readFileSync("/proc/self/limits", "utf8");
    if (!/^Max cpu time\s+2\s+2\s+seconds\s*$/m.test(report) ||
        !/^Max address space\s+1610612736\s+1610612736\s+bytes\s*$/m.test(report) ||
        !/^Max core file size\s+0\s+0\s+bytes\s*$/m.test(report) || process.env.NODE_OPTIONS ||
        process.env.AGENT_OS_VALIDATOR_TEST_SECRET || getHeapStatistics().heap_size_limit / 2 ** 20 > 96) {
        process.exit(11);
    }
    const { schemaVersion, taskId, attemptId, attempt, worker, manifest } = input;
    process.send({ schemaVersion, taskId, attemptId, attempt, worker, valid: true,
        digest: createHash("sha256").update(JSON.stringify(manifest)).digest("hex") }, error => {
        if (error) process.exitCode = 1;
        process.disconnect();
    });
});
