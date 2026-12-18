"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { fork, spawnSync } = require("node:child_process");
const { test } = require("node:test");
const queue = require("../../agent/os/TaskStore");
const { workOnce } = require("../../agent/os/TaskRunner");
const { diagnostic } = require("../../agent/os/Doctor");
const [, , widget] = require("../../docs/agent-os/package-manifest-v1-examples.json");
const gate = "AGENT_OS_ENFORCE_LINUX_VALIDATOR_LIMITS";
const profile = { cpuSeconds: 2, addressSpaceMiB: 1536, coreDumpBytes: 0 };
const prlimit = "/usr/bin/prlimit";
const cli = path.resolve(__dirname, "../../bin/agent-os-catalog.js");
const supported = process.platform === "linux" && process.arch === "x64" && process.versions.node.startsWith("22.") &&
    ["/usr", "/usr/bin", prlimit].every(file => {
        const row = fs.lstatSync(file, { throwIfNoEntry: false });
        return row?.uid === 0 && !(row.mode & 0o6022) && (file === prlimit ? row.isFile() && (row.mode & 0o111) !== 0 : row.isDirectory());
    });


function home(t) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agent-os-worker-limits-"));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    return root;
}

function envFlag(t, name, value) {
    const prior = process.env[name];
    process.env[name] = value;
    t.after(() => { if (prior === undefined) delete process.env[name]; else process.env[name] = prior; });
}

const full = { ...widget, id: "fixture.max-text", resources: { maxViewBytes: 8192 }, view: { ...widget.view, body: "🙂".repeat(2000) } };

test(supported ? "opt-in limits are active in a real child, including on the maximum static widget" :
    "an unsupported or unmapped launcher is declared unavailable, not measured as active", async t => {
    const root = home(t);
    envFlag(t, gate, "1");
    envFlag(t, "NODE_OPTIONS", "--max-old-space-size=256");
    envFlag(t, "AGENT_OS_VALIDATOR_TEST_SECRET", "synthetic-worker-boundary-value");
    assert.ok(supported || process.env.AGENT_OS_TEST_REQUIRE_KERNEL_PROFILE !== "1", "the required real kernel probe needs trusted system prlimit on Linux x64 Node 22");
    assert.deepEqual(diagnostic(root).workerResourcePolicy, { mode: supported ? "linux-prlimit-requested" : "linux-prlimit-unavailable", kernelLimits: profile });
    if (!supported) return;
    const actual = queue.enqueue(root, full);
    assert.deepEqual(await workOnce(root), { taskId: actual, accepted: true });
    const inspected = queue.enqueue(root, full);
    const probe = path.join(__dirname, "fixtures", "worker-kernel-limit-probe.js");
    assert.deepEqual(await workOnce(root, { start(_file, args, options) {
        assert.equal(options.execPath, prlimit);
        assert.deepEqual(options.env, {});
        return fork(probe, args, options);
    } }), { taskId: inspected, accepted: true });
    assert(queue.read(root).tasks.every(row => row.status === "completed" && row.attempt === 1));
});

test("a requested but unavailable kernel profile rejects before a claim or heartbeat", { timeout: 10_000 }, t => {
    const root = home(t);
    const taskId = queue.enqueue(root, full);
    const before = fs.readFileSync(path.join(root, "tasks.json"));
    const env = { ...process.env, [gate]: "1", AGENT_ENV_FILE: "none" };
    for (const action of ["work-once", "worker"]) {
        // An unsupported launcher refuses directly. On a supported platform,
        // use a tighter inherited CPU limit to exercise preflight refusal.
        const args = [cli, root, action];
        const result = supported ?
            spawnSync(prlimit, ["--cpu=1:1", "--", process.execPath, ...args], { env, encoding: "utf8", timeout: 7000 }) :
            spawnSync(process.execPath, args, { env, encoding: "utf8", timeout: 7000 });
        assert.equal(result.status, 1, result.error?.message || result.stderr);
        assert.match(result.stderr, /OS_WORKER_KERNEL_LIMITS_UNAVAILABLE/);
        assert.equal(result.stdout, "");
        assert.deepEqual(fs.readFileSync(path.join(root, "tasks.json")), before);
    }
    const { status, attempt } = queue.read(root).tasks.find(row => row.id === taskId);
    assert.equal(status, "queued");
    assert.equal(attempt, 0);
    assert.equal(fs.existsSync(path.join(root, "worker-observation.json")), false);
});

test("without explicit opt-in the existing cross-platform V8 and deadline profile is unchanged", async t => {
    const root = home(t);
    envFlag(t, gate, "0");
    assert.deepEqual(diagnostic(root).workerResourcePolicy, { mode: "v8-and-deadline", kernelLimits: null });
    const selected = queue.enqueue(root, full);
    assert.deepEqual(await workOnce(root, { start(file, args, options) {
        assert.equal(options.execPath, undefined);
        assert.deepEqual(options.execArgv, ["--max-old-space-size=64", "--max-semi-space-size=4"]);
        return fork(file, args, options);
    } }), { taskId: selected, accepted: true });
});
