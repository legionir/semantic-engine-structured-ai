"use strict";

const assert = require("assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { performance } = require("perf_hooks");
const queue = require("../agent/os/TaskStore");
const { workOnce } = require("../agent/os/TaskRunner");
const manifest = require("../docs/agent-os/example-card.json");

async function main() {
    const count = 16;
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agent-os-benchmark-"));
    const sorted = [];
    try {
        const rssStart = process.memoryUsage().rss;
        let rssSampledMax = rssStart;
        const cpuStart = process.cpuUsage();
        const begin = performance.now();
        for (let i = 0; i < count; i++) queue.enqueue(root, { ...manifest, id: `fixture.card-${i}` }, { requestId: `bench-${i}` });
        const prepared = performance.now();
        for (let i = 0; i < count; i++) {
            const start = performance.now();
            const outcome = await workOnce(root);
            assert.equal(outcome?.accepted, true);
            sorted.push(performance.now() - start);
            rssSampledMax = Math.max(rssSampledMax, process.memoryUsage().rss);
        }
        const elapsed = performance.now() - prepared;
        const completed = queue.list(root).filter(task => task.status === "completed");
        assert.equal(completed.length, count);
        const workerReports = completed.map(task => task.attempts.at(-1).checkpoint.metrics);
        assert.equal(workerReports.length, count);
        assert.ok(workerReports.every(report => report && report.rssBytes > 0));
        sorted.sort((a, b) => a - b);
        const cpu = process.cpuUsage(cpuStart);
        const round = n => Math.round(n * 100) / 100;
        console.log(JSON.stringify({
            kind: "local-manifest-driver-fixture", platform: process.platform, node: process.versions.node, count,
            preparedMs: round(prepared - begin), elapsedMs: round(elapsed),
            p50Ms: round(sorted[Math.ceil(count * 0.5) - 1]), p95Ms: round(sorted[Math.ceil(count * 0.95) - 1]),
            driverCpuMs: round((cpu.user + cpu.system) / 1000),
            driverStartRssMiB: round(rssStart / 1048576), driverSampledMaxRssMiB: round(rssSampledMax / 1048576),
            workerAfterValidationRssMaxMiB: round(Math.max(...workerReports.map(report => report.rssBytes)) / 1048576),
            workerValidationCpuTotalMs: round(workerReports.reduce((sum, report) => sum + report.cpuMicros, 0) / 1000),
            limits: "Worker RSS is sampled after validation; its CPU excludes startup. This is not child peak memory, a VPS benchmark, or a release threshold."
        }, null, 2));
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
