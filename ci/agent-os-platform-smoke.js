"use strict";

// Manually invoked fixture. It starts only the shipped loopback Console and
// the trusted manifest validator; it does not install or exercise OS services.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const net = require("node:net");
const { randomBytes } = require("node:crypto");
const { spawn, execFileSync } = require("node:child_process");
const { once } = require("node:events");
const { setTimeout: delay } = require("node:timers/promises");
const { waitFor } = require("../test/helpers/wait-for");

const repo = path.resolve(__dirname, "..");
const cli = path.join(repo, "bin", "agent.js");
const catalog = path.join(repo, "bin", "agent-os-catalog.js");
const injected = path.join(repo, "test", "agent-os", "fixtures");
const host = "127.0.0.1";
const win = process.platform === "win32";
const budget = 10_000;

function checkout() {
    const [expected, ...extra] = process.argv.slice(2);
    assert.ok(!extra.length && /^[a-f0-9]{40}$/.test(expected ?? ""), "Pass the full expected checkout SHA.");
    assert.ok(win || process.platform === "linux", "This fixture is scoped to Windows and Linux.");
    assert.equal(process.versions.node.split(".")[0], "22", "Run the fixture on Node 22.");
    const git = (...args) => execFileSync("git", args, { cwd: repo, timeout: budget, encoding: "utf8", windowsHide: true }).trim();
    assert.equal(git("rev-parse", "HEAD"), expected, "Unexpected checkout SHA.");
    assert.equal(git("status", "--porcelain", "--untracked-files=all"), "", "Run from a clean checkout.");
    return expected;
}

function context(root) {
    const home = path.join(root, "home résumé");
    const cwd = path.join(root, "work space 東京");
    fs.mkdirSync(home);
    fs.mkdirSync(cwd);
    const store = path.join(root, "queue données");
    const token = randomBytes(32).toString("hex");
    const env = {
        HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home,
        TMPDIR: root, TEMP: root, TMP: root, WORKSPACE_ROOT: cwd,
        STRUCTURED_AI_ROOT: path.join(root, "app"), STRUCTURED_AI_DATA_HOME: path.join(root, "data"),
        PROJECTS_ROOT: path.join(root, "projects"), AGENT_OS_DECLARATIVE_CATALOG: store,
        AGENT_ENV_FILE: "none", AGENT_CONSOLE_TOKEN: token, AGENT_OS_VALIDATOR_MAX_PARALLEL: "1",
        AGENT_BASE_URL: "http://127.0.0.1:9/v1", AGENT_VERBOSE: "0"
    };
    for (const key of ["PATH", "SystemRoot", "WINDIR", "COMSPEC"]) if (process.env[key]) env[key] = process.env[key];
    return { root, store, token, options: { cwd, env, windowsHide: true } };
}

async function freePort() {
    const socket = net.createServer();
    socket.listen(0, host);
    await once(socket, "listening");
    const port = socket.address().port;
    await new Promise((resolve, reject) => socket.close(error => error ? reject(error) : resolve()));
    return port;
}

async function withChild(ctx, args, action, { crash = false } = {}) {
    const proc = spawn(process.execPath, args, { ...ctx.options, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "", startError;
    proc.stdout.on("data", chunk => { stdout = (stdout + chunk).slice(-4096); });
    proc.stderr.resume(); // Do not collect host paths or credentials in the evidence report.
    proc.on("error", error => { startError = error; });
    const closed = new Promise(resolve => proc.once("close", (code, signal) => resolve({ code, signal })));
    const live = () => {
        if (startError) throw startError;
        assert.ok(proc.exitCode === null && proc.signalCode === null, "Fixture process exited unexpectedly.");
    };
    let result;
    try {
        result = await action({ live, stdout: () => stdout });
        live();
    } finally {
        const forced = crash || win;
        const delivered = proc.pid && proc.kill(forced ? "SIGKILL" : "SIGTERM");
        if (proc.pid) {
            const exit = await Promise.race([closed, delay(budget, null, { ref: false })]);
            if (!exit) {
                proc.kill("SIGKILL");
                await Promise.race([closed, delay(1000, null, { ref: false })]);
                throw new Error("Fixture process did not stop on time.");
            }
            if (!forced && delivered) assert.deepEqual(exit, { code: 0, signal: null }, "POSIX fixture failed graceful shutdown.");
            if (result !== undefined) {
                assert.ok(delivered, "The requested stop did not reach a live fixture process.");
                if (forced) assert.ok(exit.code !== 0 || exit.signal !== null, "Forced stop reported a clean exit.");
            }
        } else await closed;
    }
    return result;
}

function command(ctx, ...args) {
    return execFileSync(process.execPath, args, { ...ctx.options, timeout: budget, encoding: "utf8" });
}

function call(ctx, ...args) {
    return JSON.parse(command(ctx, catalog, ctx.store, ...args));
}

async function core(ctx, action) {
    const port = await freePort();
    const base = `http://${host}:${port}`;
    return withChild(ctx, [cli, "--serve", String(port), "--host", host], async ({ live, stdout }) => {
        await waitFor(() => { live(); return stdout().includes(base); }, { label: "loopback Core ready" });
        async function get(route) {
            const response = await fetch(base + route, { headers: { authorization: `Bearer ${ctx.token}` }, signal: AbortSignal.timeout(5000) });
            assert.equal(response.status, 200);
            return response.json();
        }
        const health = async () => assert.equal(typeof (await get("/api/health")).status, "string");
        const validation = () => get("/api/agent-os/v1/validation-status");
        await health();
        await action({ health, validation });
        await health();
        return true;
    });
}

function row(ctx, id) {
    const task = call(ctx, "tasks").find(item => item.id === id);
    assert.ok(task, "Expected a durable fixture task.");
    return task;
}

async function runWorker(ctx, id) {
    return withChild(ctx, [catalog, ctx.store, "worker"], async ({ live, stdout }) => {
        let observed;
        await waitFor(() => {
            live();
            const records = stdout().split(/\r?\n/).slice(0, -1).filter(line => /^\{.*\}$/.test(line)).map(line => JSON.parse(line));
            const ready = records.find(record => record.status === "ready");
            if (ready) assert.deepEqual(ready, { worker: "manifest-validation", status: "ready", parallelism: 1 });
            observed = records.find(record => record.taskId === id);
            return Boolean(ready && observed);
        }, { label: "standalone Worker emits the exact validation outcome", intervalMs: 100 });
        const persisted = call(ctx, "trace", id);
        assert.equal(persisted.attempts.length, 1);
        assert.deepEqual(observed, { taskId: id, accepted: true, attemptId: persisted.attempts[0].attemptId,
            outcome: "completed", taskStatus: "completed" });
        assert.equal(persisted.status, "completed");
        assert.equal(persisted.attempts[0].checkpointRecorded, true);
        return observed.attemptId;
    });
}

async function checkObservation(validation) {
    const { daemonObservation } = await validation();
    assert.deepEqual(Object.keys(daemonObservation).sort(), ["lastCheckedAt", "slots", "state"]);
    assert.ok(["recent", "stale"].includes(daemonObservation.state));
    assert.ok(Number.isSafeInteger(daemonObservation.lastCheckedAt) && daemonObservation.lastCheckedAt > 0);
    const { slots, lastCheckedAt } = daemonObservation;
    assert.deepEqual(Object.keys(slots).sort(), ["configured", "inUse", "peakObserved"]);
    assert.equal(slots.configured, 1);
    assert.ok([0, 1].includes(slots.inUse));
    assert.ok([0, 1].includes(slots.peakObserved) && slots.inUse <= slots.peakObserved);
    return { lastCheckedAt, slots };
}

async function recover(ctx, card, phase, deadline = 10_100) {
    // Use the existing benign, deterministic fault fixtures. Only the fixture
    // clock is simulated; process death, IPC, queue writes and restart are real.
    const clock = path.join(ctx.store, "test-clock");
    function at(time, ...args) {
        fs.writeFileSync(clock, String(time));
        return JSON.parse(command(ctx, "--require", path.join(injected, "worker-fallback-clock.js"), catalog, ctx.store, ...args));
    }
    const { taskId } = at(100, "queue-validation", card, "--max-attempts", "2", "--retry-base-ms", "100");
    await withChild(ctx, [path.join(injected, "crash-validation-controller.js"), ctx.store, phase], async ({ live, stdout }) => {
        await waitFor(() => { live(); return stdout().trim() === phase; }, { label: "durable crash boundary" });
        const active = row(ctx, taskId);
        assert.equal(active.status, "running");
        assert.equal(active.leaseUntil, deadline);
        assert.equal(Boolean(active.attempts[0].checkpoint), phase === "after-checkpoint");
        return true;
    }, { crash: true });
    assert.equal(at(deadline - 1, "work-once"), null);
    assert.equal(row(ctx, taskId).status, "running");
    assert.equal(at(deadline, "work-once"), null);
    if (phase === "after-claim") {
        assert.equal(row(ctx, taskId).readyAt, deadline + 100);
        assert.equal(at(deadline + 99, "work-once"), null);
        assert.deepEqual(at(deadline + 100, "work-once"), { taskId, accepted: true });
    }
    assert.equal(row(ctx, taskId).status, "completed");
    assert.deepEqual(row(ctx, taskId).attempts.map(item => item.outcome), phase === "after-claim" ? ["interrupted", "completed"] : ["recovered"]);
    assert.equal(at(deadline + 1000, "work-once"), null);
}

async function main() {
    const testedSha = checkout();
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agent os café 東京-"));
    const ctx = context(root);
    try {
        const card = path.join(root, "manifest café 東京.json");
        fs.copyFileSync(path.join(repo, "docs", "agent-os", "example-card.json"), card);
        const version = require("../package.json").version;
        assert.equal(command(ctx, cli, "--version").trim(), version);
        assert.equal(call(ctx, "doctor").queue.entries, 0);
        let completed, lastCheck;
        await core(ctx, async ({ health, validation }) => {
            assert.deepEqual((await validation()).daemonObservation, { state: "not-reported", lastCheckedAt: null });
            const first = call(ctx, "queue-validation", card).taskId;
            const firstAttempt = await runWorker(ctx, first);
            const stoppedCheck = await checkObservation(validation);
            const second = call(ctx, "queue-validation", card).taskId;
            await health();
            assert.equal(row(ctx, second).status, "queued", "Core does not run the stopped Worker's queue.");
            assert.deepEqual(await checkObservation(validation), stoppedCheck, "a healthy Core does not refresh a stopped Worker's recorded check or slot sample");
            const secondAttempt = await runWorker(ctx, second);
            lastCheck = await checkObservation(validation);
            completed = [[first, firstAttempt], [second, secondAttempt]];
        });
        await core(ctx, async ({ validation }) => {
            assert.deepEqual(await checkObservation(validation), lastCheck, "Core restart reads the same historical Worker check and slot sample");
            for (const [id, attemptId] of completed) {
                const trace = call(ctx, "trace", id);
                assert.deepEqual(trace.attempts.map(item => [item.attemptId, item.outcome]), [[attemptId, "completed"]]);
            }
        });
        await recover(ctx, card, "after-claim");
        await recover(ctx, card, "after-checkpoint");
        assert.equal(call(ctx, "doctor").queue.running, 0);
    } finally {
        fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
    }
    assert.equal(checkout(), testedSha);
    console.log(JSON.stringify({ schemaVersion: 1, testedSha, platform: process.platform, arch: process.arch,
        osRelease: os.release(), osVersion: os.version(), node: process.version,
        passed: ["legacy-node-entry", "loopback-core-restart", "owned-worker-start-stop-restart",
            "unicode-and-space-fixture-paths", "exact-cli-task-attempt-correlation", "historical-worker-check-and-slots-after-worker-stop-and-core-restart",
            "claim-crash-retry", "verified-checkpoint-crash-recovery"],
        stopMode: win ? "owned-process-forced-termination-only" : "graceful-sigterm; forced-crash-fixture",
        notExercised: ["host-service-control", "reboot", "windows-console-ctrl-c", "native-pty", "executable-app-sandbox",
            "agent-dispatch", "global-package-install", "full-ci"] }, null, 2));
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
