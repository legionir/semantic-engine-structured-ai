"use strict";

// Local fixture only: the fixed manifest queue and actual standalone CLI.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync, spawn } = require("node:child_process");
const { createHash } = require("node:crypto");
const { createInterface } = require("node:readline");
const { performance } = require("node:perf_hooks");
const { setTimeout: delay } = require("node:timers/promises");
const queue = require("../agent/os/TaskStore");
const { limits } = require("../agent/os/ManifestWorkerAdapter");
const manifest = require("../docs/agent-os/example-card.json");
const { bootCore, health } = require("./fixtures/agent-os-benchmark-core-client");

const repo = path.resolve(__dirname, "..");
const cli = path.join(repo, "bin", "agent-os-catalog.js");
const slotsOrder = [1, 4, 4, 1];
const count = 16;
const sampleGapMs = 40;
const procSampleCadenceMs = 40;
const idleSampleMs = 400;
const round = n => Math.round(n * 100) / 100;
const mib = n => round(n / 1048576);
const corpus = Array.from({ length: count }, (_, i) => ({ ...manifest, id: `fixture.daemon-card-${i}` }));
const corpusSha256 = createHash("sha256").update(JSON.stringify(corpus)).digest("hex");

function quantiles(values) {
    assert.ok(values.length && values.every(n => Number.isFinite(n) && n >= 0), "Missing or invalid timings");
    const sorted = [...values].sort((a, b) => a - b);
    const at = fraction => round(sorted[Math.ceil(sorted.length * fraction) - 1]);
    return { p50Ms: at(0.5), p95Ms: at(0.95), maxMs: round(sorted.at(-1)) };
}

function procValue(read) {
    try { return read(); }
    catch (error) {
        if (["ENOENT", "ESRCH", "EACCES", "EPERM", "ENOTDIR"].includes(error.code)) return null;
        throw error;
    }
}

function procStatusKb(pid, metric) {
    const value = procValue(() => fs.readFileSync(`/proc/${pid}/status`, "utf8"));
    const match = value && new RegExp(`^${metric}:\\s+(\\d+) kB$`, "m").exec(value);
    const kb = match ? Number(match[1]) : NaN;
    return Number.isSafeInteger(kb) && kb > 0 ? kb : null;
}

function procChildren(pid) {
    const children = procValue(() => {
        const threads = fs.readdirSync(`/proc/${pid}/task`).filter(name => /^[1-9][0-9]*$/.test(name));
        const raw = threads.flatMap(id => fs.readFileSync(`/proc/${pid}/task/${id}/children`, "utf8").trim().split(/\s+/).filter(Boolean));
        return [...new Set(raw)].sort();
    });
    return children?.length <= 16 && children.every(id => /^[1-9][0-9]*$/.test(id)) ? children : null;
}

function processSampler(pid) {
    let total = 0, successful = 0, maxSumKiB = 0, maxChildren = 0, unexpected;
    const timer = setInterval(() => {
        total++;
        try {
            const children = procChildren(pid);
            if (!children) return;
            const rss = [pid, ...children].map(id => procStatusKb(id, "VmRSS"));
            if (rss.includes(null) || JSON.stringify(procChildren(pid)) !== JSON.stringify(children)) return;
            successful++;
            maxSumKiB = Math.max(maxSumKiB, rss.reduce((sum, kb) => sum + kb, 0));
            maxChildren = Math.max(maxChildren, children.length);
        } catch (error) { unexpected ??= error; }
    }, procSampleCadenceMs);
    return {
        stop() { clearInterval(timer); },
        read() {
            if (unexpected) throw unexpected;
            return { attempted: total, complete: successful, maxDirectChildrenObserved: successful ? maxChildren : null,
                daemonPlusChildrenSampledRssMaxMiB: successful ? mib(maxSumKiB * 1024) : null };
        }
    };
}

async function daemon(root, store, slots, ids) {
    const env = {
        HOME: path.join(root, "fixture-home"), WORKSPACE_ROOT: path.join(root, "workspace"),
        STRUCTURED_AI_ROOT: path.join(root, "worker-app"), STRUCTURED_AI_DATA_HOME: path.join(root, "worker-data"),
        PROJECTS_ROOT: path.join(root, "worker-projects"), AGENT_ENV_FILE: "none", AGENT_OS_VALIDATOR_MAX_PARALLEL: String(slots),
        AGENT_OS_ENFORCE_LINUX_VALIDATOR_LIMITS: "0", AGENT_VERBOSE: "0"
    };
    for (const name of ["PATH", "TMPDIR", "LANG"]) if (process.env[name]) env[name] = process.env[name];
    const launched = performance.now();
    const child = spawn(process.execPath, [cli, store, "worker"], { env, cwd: env.WORKSPACE_ROOT, stdio: ["ignore", "pipe", "pipe"] });
    let spawnError;
    child.once("error", error => { spawnError = error; });
    const ended = new Promise(resolve => child.once("close", (code, signal) => resolve([code, signal])));
    const lines = createInterface({ input: child.stdout });
    const outcomes = new Map(), tail = [];
    let readyMs = null, lastAt, stderr = "", timeout;
    child.stderr.on("data", part => { stderr = (stderr + part).slice(-2048); });
    const sampler = processSampler(child.pid);
    const safety = new Promise((_, reject) => { timeout = setTimeout(() => reject(new Error("Fixture daemon timed out")), 30_000); });
    const complete = new Promise((resolve, reject) => lines.on("line", line => {
        if (outcomes.size === count) { tail.push(line); return; }
        try {
            const record = JSON.parse(line);
            if (readyMs === null) {
                assert.deepEqual(record, { worker: "manifest-validation", status: "ready", parallelism: slots });
                readyMs = performance.now() - launched;
            } else {
                assert.ok(ids.has(record.taskId) && !outcomes.has(record.taskId), "Daemon response must name a new fixture task");
                assert.ok(record.accepted && record.outcome === "completed" && record.taskStatus === "completed", "Fixture task did not complete on its first attempt");
                outcomes.set(record.taskId, record.attemptId);
                if (outcomes.size === count) { lastAt = performance.now(); resolve(); }
            }
        } catch (error) { reject(error); }
    }));
    try {
        await Promise.race([complete, safety, ended.then(() => {
            if (spawnError) throw spawnError;
            if (outcomes.size !== count) throw new Error(`Daemon stopped before completing the corpus: ${stderr}`);
        })]);
        sampler.stop();
        const procSamples = sampler.read();
        const ownPeakKiB = procStatusKb(child.pid, "VmHWM");
        const daemonPeakRssAtReadoutMiB = ownPeakKiB === null ? null : mib(ownPeakKiB * 1024);
        const stopping = performance.now();
        assert.equal(child.kill("SIGTERM"), true);
        const [code, signal] = await Promise.race([ended, safety]);
        assert.equal(code, 0, `Daemon termination: ${code}/${signal} ${stderr}`);
        assert.deepEqual(JSON.parse(tail.join("\n")), { worker: "manifest-validation", status: "stopped", parallelism: slots, peakInFlight: slots });
        return { outcomes, daemonPeakRssAtReadoutMiB, procSamples, cliReadyMs: round(readyMs), spawnToLastOutcomeMs: round(lastAt - launched),
            gracefulStopMs: round(performance.now() - stopping), peakClaimedUnsettled: slots };
    } finally {
        clearTimeout(timeout);
        sampler.stop();
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
        await ended;
        lines.close();
    }
}

async function runLeg(parent, slots, index) {
    const root = path.join(parent, `leg-${index}`);
    const store = path.join(root, "catalog");
    fs.mkdirSync(store, { mode: 0o700, recursive: true });
    const core = bootCore(root, store);
    try {
        const base = await core.base();
        await health(base);
        const idleStart = await core.sample();
        const idleAt = performance.now();
        await delay(idleSampleMs);
        const idleEnd = await core.sample();
        const prep = performance.now();
        const idleElapsedMs = round(prep - idleAt);
        const admitted = Date.now();
        const ids = new Set(corpus.map((card, i) => queue.enqueue(store, card, { at: admitted, requestId: `bench-${i}` })));
        const enqueueMs = round(performance.now() - prep);
        const latencies = [];
        let closed = false, sampleFailure;
        const samples = (async () => {
            while (!closed) {
                latencies.push(await health(base));
                if (!closed) await delay(sampleGapMs);
            }
        })().catch(error => { sampleFailure = error; });
        let result;
        try { result = await daemon(root, store, slots, ids); }
        finally { closed = true; await samples; }
        if (sampleFailure) throw sampleFailure;
        const coreAfter = await core.sample();
        const loadedElapsedMs = round(performance.now() - prep);
        const rows = queue.list(store);
        assert.equal(rows.length, count);
        assert.equal(new Set(result.outcomes.values()).size, count, "Every daemon outcome has an independent attempt");
        assert.equal(rows.every(row => ids.has(row.id) && row.status === "completed" && row.attempts.length === 1), true);
        const attempts = rows.map(row => row.attempts[0]);
        assert.ok(rows.every(row => row.attempts[0].id === result.outcomes.get(row.id) && row.attempts[0].outcome === "completed" && row.result === "manifest-valid"));
        const metrics = attempts.map(attempt => attempt.checkpoint?.metrics);
        assert.ok(metrics.every(sample => sample && sample.rssBytes > 0 && sample.cpuMicros >= 0));
        const { outcomes: _outcomes, ...timings } = result;
        assert.ok(idleStart.cpuMicros <= idleEnd.cpuMicros && idleEnd.cpuMicros <= coreAfter.cpuMicros);
        return { sequence: index, slots, completed: rows.length, attempts: attempts.length, enqueueMs, ...timings,
            admissionToClaim: quantiles(attempts.map(attempt => attempt.startedAt - admitted)),
            claimToCompletion: quantiles(attempts.map(attempt => attempt.endedAt - attempt.startedAt)),
            admissionToCompletion: quantiles(attempts.map(attempt => attempt.endedAt - admitted)),
            childValidationCpuTotalMs: round(metrics.reduce((sum, sample) => sum + sample.cpuMicros, 0) / 1000),
            childPointRssMaxMiB: mib(Math.max(...metrics.map(sample => sample.rssBytes))),
            queueBytes: fs.statSync(path.join(store, "tasks.json")).size,
            core: { idleElapsedMs, loadedElapsedMs, idleCpuMs: round((idleEnd.cpuMicros - idleStart.cpuMicros) / 1000),
                idleRssMiB: mib(idleEnd.rssBytes), loadedCpuMs: round((coreAfter.cpuMicros - idleEnd.cpuMicros) / 1000),
                loadedPeakRssMiB: mib(coreAfter.peakRssBytes), health: { samples: latencies.length, ...quantiles(latencies) } }
        };
    } finally { await core.stop(); }
}

async function main() {
    assert.equal(process.platform, "linux", "The standalone benchmark uses Linux process observations and graceful signals");
    assert.equal(process.argv.length, 2, "This fixture has one fixed corpus and accepts no paths, queue or options");
    const git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8", timeout: 5000 }).trim();
    const commit = git("rev-parse", "HEAD");
    assert.match(commit, /^[a-f0-9]{40}$/);
    assert.equal(git("status", "--porcelain"), "", "Run on a clean checkout so the report identifies its exact implementation");
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agent-os-daemon-benchmark-"));
    const measurements = [];
    try {
        for (const [i, slots] of slotsOrder.entries()) measurements.push(await runLeg(root, slots, i + 1));
        assert.equal(git("status", "--porcelain"), "", "The source checkout changed during measurement");
        assert.equal(git("rev-parse", "HEAD"), commit, "The commit changed during measurement");
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
    console.log(JSON.stringify({ kind: "agent-os-local-standalone-daemon-benchmark", commit, platform: process.platform, kernel: os.release(),
        architecture: process.arch, node: process.versions.node, cpuAvailabilityHint: os.availableParallelism(),
        corpus: { count, sha256: corpusSha256, slotsOrder, minHealthGapMs: sampleGapMs, procSampleCadenceMs, workerLimits: limits, optionalKernelProfile: false },
        measurements,
        limits: "Local fixture observations only. Core samples include measurement overhead; health probes are serial. PID peak is daemon-only at readout; the sampled RSS sum may count shared pages more than once and miss short spikes. Child checkpoint RSS is a point observation. No RSS measurement is a hard quota. No shared-system, target VPS, Windows, or release claims."
    }, null, 2));
}

main().catch(error => { console.error(error); process.exitCode = 1; });
