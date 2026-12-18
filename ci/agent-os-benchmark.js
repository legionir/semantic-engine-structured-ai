"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { fork } = require("node:child_process");
const { once } = require("node:events");
const { performance } = require("node:perf_hooks");
const { setTimeout: delay } = require("node:timers/promises");
const queue = require("../agent/os/TaskStore");
const { workOnce } = require("../agent/os/TaskRunner");
const { limits: workerLimits } = require("../agent/os/ManifestWorkerAdapter");
const manifest = require("../docs/agent-os/example-card.json");
const token = "local-benchmark-core-fixture-token";
let reported = false;

const count = 16;
const idleSampleMs = 1000;
const round = n => Math.round(n * 100) / 100;
const mib = bytes => round(bytes / 1048576);
const elapsed = since => performance.now() - since;

function quantiles(values) {
    assert.ok(values.length > 0);
    const sorted = [...values].sort((a, b) => a - b);
    const percentile = fraction => round(sorted[Math.ceil(sorted.length * fraction) - 1]);
    return { p50Ms: percentile(0.5), p95Ms: percentile(0.95) };
}

function bootCore(root, store) {
    const home = path.join(root, "fixture-home");
    const workspace = path.join(root, "workspace");
    fs.mkdirSync(home);
    fs.mkdirSync(workspace);
    const env = {
        HOME: home, WORKSPACE_ROOT: workspace, STRUCTURED_AI_ROOT: path.join(root, "app"),
        STRUCTURED_AI_DATA_HOME: path.join(root, "data"), PROJECTS_ROOT: path.join(root, "projects"),
        AGENT_OS_DECLARATIVE_CATALOG: store, AGENT_ENV_FILE: "none", AGENT_VERBOSE: "0",
        AGENT_BASE_URL: "http://127.0.0.1:9/v1", AGENT_CONSOLE_TOKEN: token
    };
    for (const key of ["PATH", "SystemRoot", "WINDIR", "COMSPEC", "TMP", "TEMP"]) if (process.env[key]) env[key] = process.env[key];
    const child = fork(path.join(__dirname, "fixtures", "agent-os-benchmark-core.js"), [], {
        cwd: workspace, env, execArgv: [], stdio: ["ignore", "ignore", "inherit", "ipc"]
    });
    const exit = once(child, "exit");
    const message = async (command, timeoutMs) => {
        const receiving = once(child, "message", { signal: AbortSignal.timeout(timeoutMs) }).then(([value]) => value);
        const competing = [receiving, exit.then(([code, signal]) => { throw new Error(`Core fixture stopped early: ${code}/${signal}`); })];
        if (command) competing.push(new Promise((_, reject) => child.send(command, error => { if (error) reject(error); })));
        return Promise.race(competing);
    };
    return {
        async base() {
            const { port } = await message(null, 10000);
            assert.ok(Number.isInteger(port) && port >= 1 && port <= 65535);
            return `http://127.0.0.1:${port}`;
        },
        async sample() {
            const metrics = await message("sample", 5000);
            for (const value of [metrics.cpuMicros, metrics.rssBytes, metrics.peakRssBytes]) assert.ok(Number.isSafeInteger(value) && value > 0);
            return metrics;
        },
        async stop() {
            const fallback = setTimeout(() => child.kill("SIGKILL"), 5000);
            try {
                if (child.connected) child.send("stop", error => { if (error && child.connected) child.disconnect(); });
                const [code, signal] = await exit;
                assert.equal(code, 0, `Core fixture termination: ${code}/${signal}`);
            } finally { clearTimeout(fallback); }
        }
    };
}

async function health(base) {
    const start = performance.now();
    const response = await fetch(`${base}/api/health`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(5000) });
    assert.equal(response.status, 200);
    assert.equal(typeof (await response.json()).status, "string");
    return elapsed(start);
}

function linuxPeak(pid) {
    if (process.platform !== "linux" || !Number.isSafeInteger(pid) || pid <= 0) return null;
    try {
        const status = fs.readFileSync(`/proc/${pid}/status`, "utf8");
        const peak = Number(/^VmHWM:\s+(\d+) kB$/m.exec(status)?.[1]);
        return Number.isSafeInteger(peak) && peak > 0 ? peak * 1024 : null;
    } catch (error) {
        // The worker can exit before its queued reply is observed. Absence is
        // missing evidence, never a zero peak or a worker validation failure.
        if (error.code === "ENOENT" || error.code === "ESRCH" || error.code === "EACCES" || error.code === "EPERM") return null;
        throw error;
    }
}

async function runCorpus(root, base) {
    const durations = [], healthDurations = [], peaks = [];
    const rssStart = process.memoryUsage.rss();
    let rssSampledMax = rssStart;
    let childActive = false;
    let sampleError;
    const cpuStart = process.cpuUsage();
    const begin = performance.now();
    for (let i = 0; i < count; i++) queue.enqueue(root, { ...manifest, id: `fixture.card-${i}` }, { requestId: `bench-${i}` });
    const prepared = performance.now();
    const start = (entry, args, options) => {
        assert.equal(childActive, false, "one validation child in flight");
        const child = fork(entry, args, options);
        childActive = true;
        child.once("message", () => {
            try { peaks.push(linuxPeak(child.pid)); }
            catch (error) { sampleError = error; }
        });
        child.once("close", () => { childActive = false; });
        return child;
    };
    for (let i = 0; i < count; i++) {
        const at = performance.now();
        const [outcome, healthy] = await Promise.all([
            workOnce(root, { start }).then(result => { durations.push(elapsed(at)); return result; }), health(base)
        ]);
        assert.equal(outcome?.accepted, true);
        assert.equal(childActive, false);
        if (sampleError) throw sampleError;
        healthDurations.push(healthy);
        rssSampledMax = Math.max(rssSampledMax, process.memoryUsage.rss());
    }
    const completed = queue.list(root);
    assert.equal(completed.length, count);
    assert.ok(completed.every(task => task.status === "completed" && task.attempts.length === 1 && task.attempts[0].outcome === "completed"));
    const reports = completed.map(task => task.attempts[0].checkpoint.metrics);
    assert.ok(reports.every(report => report && report.rssBytes > 0));
    assert.equal(peaks.length, count);
    const availablePeaks = peaks.filter(value => value !== null);
    const cpu = process.cpuUsage(cpuStart);
    return {
        preparedMs: round(prepared - begin), elapsedMs: round(elapsed(prepared)), ...quantiles(durations),
        driverCpuMs: round((cpu.user + cpu.system) / 1000),
        driverStartRssMiB: mib(rssStart), driverSampledMaxRssMiB: mib(rssSampledMax),
        workerAfterValidationRssMaxMiB: mib(Math.max(...reports.map(report => report.rssBytes))),
        workerValidationCpuTotalMs: round(reports.reduce((sum, report) => sum + report.cpuMicros, 0) / 1000),
        workerPeakAtReply: { samples: availablePeaks.length, expected: count, maxMiB: availablePeaks.length ? mib(Math.max(...availablePeaks)) : null },
        health: { responses: healthDurations.length, ...quantiles(healthDurations) },
        queueBytes: fs.statSync(path.join(root, "tasks.json")).size
    };
}

async function main() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agent-os-benchmark-"));
    const store = path.join(root, "catalog");
    const begin = performance.now();
    let core, report;
    try {
        core = bootCore(root, store);
        const base = await core.base();
        await health(base); // Warm the real health route before the idle sample.
        const coreWarmupMs = elapsed(begin);
        const started = await core.sample();
        const idleStart = performance.now();
        await delay(idleSampleMs);
        const idle = await core.sample();
        const idleElapsedMs = elapsed(idleStart);
        const corpus = await runCorpus(store, base);
        const loaded = await core.sample();
        await health(base);
        assert.ok(started.cpuMicros <= idle.cpuMicros && idle.cpuMicros <= loaded.cpuMicros);
        report = {
            kind: "local-manifest-driver-fixture", platform: process.platform, architecture: process.arch, node: process.versions.node, count,
            workerLimits, ...corpus,
            core: { warmupMs: round(coreWarmupMs), idleElapsedMs: round(idleElapsedMs), idleCpuMs: round((idle.cpuMicros - started.cpuMicros) / 1000),
                idleRssMiB: mib(idle.rssBytes), loadedRssMiB: mib(loaded.rssBytes), loadedPeakRssMiB: mib(loaded.peakRssBytes),
                corpusCpuMs: round((loaded.cpuMicros - idle.cpuMicros) / 1000) },
            limits: "Linux worker high-water RSS is observed at reply; a child that exits before sampling or cannot be inspected may be missing. Worker validation CPU excludes startup. The fixed V8 settings are not an RSS or CPU quota. This fixture is not a reference VPS or release threshold."
        };
    } finally {
        try { if (core) await core.stop(); }
        finally { fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 }); }
    }
    console.log(JSON.stringify(report, null, 2));
    reported = true;
}
process.once("beforeExit", code => {
    if (code === 0 && !reported) {
        console.error("The benchmark did not publish a complete report.");
        process.exitCode = 1;
    }
});
main().catch(error => { console.error(error); process.exitCode = 1; });
