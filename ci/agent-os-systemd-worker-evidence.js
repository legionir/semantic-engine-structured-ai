"use strict";

// OPS-701 guest-run evidence. This code never installs, starts, stops,
// enables, reloads or reboots a unit. The operator performs those steps on
// a separately approved disposable full VM, not the host.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { setTimeout: delay } = require("node:timers/promises");
const { createHash } = require("node:crypto");

const repo = path.resolve(__dirname, "..");
const unit = "agent-os-fixture-worker.service";
const catalogCli = path.join(repo, "bin", "agent-os-catalog.js");
const standard = path.join(repo, "deploy", "agent-os-validation-worker.service");
const installPath = path.join("/etc/systemd/system", unit);
const limits = { commandMs: 5000, waitChecks: 150, sampleMs: 250 };
const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");

function call(bin, args, options = {}) {
    return execFileSync(bin, args, { cwd: repo, encoding: "utf8", timeout: limits.commandMs, ...options }).trim();
}

function prepareContext(expectedSha, root) {
    assert.equal(process.platform, "linux");
    assert.match(expectedSha ?? "", /^[a-f0-9]{40}$/);
    assert.match(call("/usr/bin/systemd-detect-virt", ["--vm"]), /^(?:microsoft|oracle|kvm|qemu|vmware)$/,
        "Run on the approved full guest, not the host, a container or WSL.");
    assert.ok(process.geteuid() > 0 && process.getegid() > 0, "Run as the dedicated unprivileged Worker test account.");
    assert.equal(process.versions.node.split(".")[0], "22");
    assert.equal(call("git", ["rev-parse", "HEAD"]), expectedSha);
    assert.equal(call("git", ["status", "--porcelain", "--untracked-files=all"]), "");
    const fixture = fs.realpathSync(root);
    assert.ok(fixture !== repo && !fixture.startsWith(repo + path.sep) && !repo.startsWith(fixture + path.sep), "Keep source and fixture directories separate.");
    for (const name of [fixture, repo, process.execPath]) {
        assert.match(name, /^\/(?:opt|srv|usr)\/[a-zA-Z0-9_./-]+$/,
            "Use dedicated unambiguous paths under /srv or /opt (system Node can be in /usr). The service hides home and tmp.");
    }
    const dir = fs.lstatSync(fixture);
    assert.ok(dir.isDirectory() && dir.uid === process.geteuid() && !(dir.mode & 0o077), "Use a private owner-only fixture directory.");
    const localUnit = path.join(fixture, unit);
    const store = path.join(fixture, "store");
    const sample = path.join(fixture, "fixture-card.json");
    const marker = phase => path.join(fixture, `${phase}.json`);
    const bootId = fs.readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
    assert.match(bootId, /^[0-9a-f-]{36}$/);
    const boot = sha256(bootId);
    const args = [process.execPath, catalogCli, store, "worker"];
    const baseEnv = { HOME: fixture, PATH: "/usr/bin:/bin", AGENT_ENV_FILE: "none", AGENT_OS_VALIDATOR_MAX_PARALLEL: "1" };
    const useCatalog = (...tail) => JSON.parse(call(process.execPath, [catalogCli, store, ...tail], { env: baseEnv }));
    return { expectedSha, fixture, localUnit, store, sample, useCatalog, marker, boot, args };
}

function save(file, contents) { fs.writeFileSync(file, JSON.stringify(contents, null, 2) + "\n", { mode: 0o600, flag: "wx" }); }
function get(ctx, phase) {
    const doc = JSON.parse(fs.readFileSync(ctx.marker(phase), "utf8"));
    assert.equal(doc.expectedSha, ctx.expectedSha);
    assert.equal(doc.unitSha256, sha256(fs.readFileSync(ctx.localUnit)));
    return doc;
}

function renderUnit(original, { uid, gid, cwd, store, args }) {
    assert.ok(Number.isInteger(uid) && uid > 0 && Number.isInteger(gid) && gid > 0, "Use unprivileged numeric identities.");
    assert.equal(args.length, 4);
    assert.equal(args[2], store);
    assert.equal(args[3], "worker");
    for (const item of [cwd, store, ...args.slice(0, 3)]) assert.match(item, /^\/(?:opt|srv|usr)\/[a-zA-Z0-9_./-]+$/);
    const directives = new Map([["User", uid], ["Group", gid], ["WorkingDirectory", cwd], ["ExecStart", args.join(" ")], ["ReadWritePaths", store]]);
    function once(key) { assert.equal(original.split("\n").filter(line => line.startsWith(`${key}=`)).length, 1, `${key} must occur once in the template.`); }
    for (const key of [...directives.keys(), "Type", "PrivateNetwork", "NoNewPrivileges"]) once(key);
    assert.doesNotMatch(original, /^Environment(?:File)?=/m, "Do not load host environment or secrets into the fixture.");
    assert.match(original, /^Type=simple$/m);
    assert.match(original, /^PrivateNetwork=true$/m);
    assert.match(original, /^NoNewPrivileges=true$/m);
    return original.replace(/^([A-Za-z]+)=.*$/gm, (line, key) => directives.has(key) ? `${key}=${directives.get(key)}` : line)
        .replace(/^Type=simple$/m, "Type=simple\nEnvironment=AGENT_ENV_FILE=none AGENT_OS_VALIDATOR_MAX_PARALLEL=1");
}

function prepare(ctx) {
    assert.deepEqual(fs.readdirSync(ctx.fixture), [], "Use an empty fixture directory.");
    const revised = renderUnit(fs.readFileSync(standard, "utf8"),
        { uid: process.geteuid(), gid: process.getegid(), cwd: repo, args: ctx.args, store: ctx.store });
    fs.mkdirSync(ctx.store, { mode: 0o700 });
    fs.copyFileSync(path.join(repo, "docs", "agent-os", "example-card.json"), ctx.sample, fs.constants.COPYFILE_EXCL);
    fs.writeFileSync(ctx.localUnit, revised, { mode: 0o600, flag: "wx" });
    const first = ctx.useCatalog("queue-validation", ctx.sample, "--request-id", "fixture-strict-systemd-first").taskId;
    save(ctx.marker("prepared"), { expectedSha: ctx.expectedSha, unitSha256: sha256(revised), boot: ctx.boot, first });
    return { stage: "prepared", testedSha: ctx.expectedSha, unit, path: ctx.localUnit, taskId: first, changesToServiceManager: false };
}

function readUnit(ctx, active) {
    const props = ["Id", "LoadState", "ActiveState", "MainPID", "FragmentPath", "DropInPaths", "UnitFileState", "InvocationID"];
    const raw = call("/usr/bin/systemctl", ["show", "--property", props.join(","), "--", unit]);
    const values = Object.fromEntries(raw.split("\n").map(line => { const i = line.indexOf("="); return [line.slice(0, i), line.slice(i + 1)]; }));
    assert.equal(values.Id, unit);
    assert.equal(values.LoadState, "loaded");
    assert.equal(values.ActiveState, active ? "active" : "inactive");
    assert.equal(values.FragmentPath, installPath);
    assert.equal(values.DropInPaths, "");
    assert.equal(values.UnitFileState, "enabled");
    assert.ok(fs.readFileSync(installPath).equals(fs.readFileSync(ctx.localUnit)), "The loaded test unit must match the staged bytes.");
    if (active) {
        assert.match(values.MainPID, /^[1-9][0-9]*$/);
        assert.match(values.InvocationID, /^[a-f0-9]{32}$/);
        const command = fs.readFileSync(`/proc/${values.MainPID}/cmdline`, "utf8").split("\u0000");
        assert.deepEqual(command, [...ctx.args, ""], "Only the exact fixture validator process satisfies the check.");
    } else assert.equal(values.MainPID, "0");
    return values;
}

async function completed(ctx, id) {
    for (let sample = 0; sample < limits.waitChecks; sample++) {
        const trace = ctx.useCatalog("trace", id);
        if (trace.status === "completed") {
            assert.equal(trace.attempts.length, 1);
            assert.equal(trace.attempts[0].outcome, "completed");
            assert.equal(trace.attempts[0].checkpointRecorded, true);
            return trace.attempts[0].attemptId;
        }
        assert.ok(["queued", "running"].includes(trace.status), "The exact validation did not stay runnable.");
        await delay(limits.sampleMs);
    }
    throw new Error("Timed out waiting for the exact fixture task to complete.");
}

async function recordStarted(ctx) {
    const seed = get(ctx, "prepared");
    assert.equal(ctx.boot, seed.boot);
    const active = readUnit(ctx, true);
    const firstAttempt = await completed(ctx, seed.first);
    assert.equal(readUnit(ctx, true).InvocationID, active.InvocationID);
    save(ctx.marker("started"), { ...seed, invocation: active.InvocationID, firstAttempt });
    return { stage: "managed-worker-started", testedSha: ctx.expectedSha, firstAttempt };
}

function recordStopped(ctx) {
    const started = get(ctx, "started");
    assert.equal(ctx.boot, started.boot);
    readUnit(ctx, false);
    assert.ok(!fs.existsSync(ctx.marker("stopped")), "The stopped task has already been recorded; do not queue another one.");
    const second = ctx.useCatalog("queue-validation", ctx.sample, "--request-id", "fixture-strict-systemd-second").taskId;
    assert.notEqual(second, started.first);
    assert.equal(ctx.useCatalog("trace", second).status, "queued");
    readUnit(ctx, false);
    save(ctx.marker("stopped"), { ...started, second });
    return { stage: "managed-worker-stopped-and-task-queued", testedSha: ctx.expectedSha, taskId: second };
}

async function recordRebooted(ctx) {
    const before = get(ctx, "stopped");
    assert.notEqual(ctx.boot, before.boot, "A different guest boot ID is required.");
    const active = readUnit(ctx, true);
    assert.notEqual(active.InvocationID, before.invocation);
    const secondAttempt = await completed(ctx, before.second);
    assert.equal(readUnit(ctx, true).InvocationID, active.InvocationID);
    assert.equal(await completed(ctx, before.first), before.firstAttempt);
    const result = { schemaVersion: 1, testedSha: ctx.expectedSha, unitSha256: before.unitSha256, platform: process.platform,
        kernelRelease: os.release(), systemd: call("/usr/bin/systemctl", ["--version"]).split("\n")[0],
        passed: ["exact-managed-worker-start", "explicit-managed-worker-stop", "queued-task-survives-guest-reboot",
            "enabled-system-unit-starts-after-guest-reboot", "no-duplicate-completion"],
        excluded: ["core-service-management", "active-crash-recovery", "real-projects", "production", "windows"] };
    save(ctx.marker("rebooted"), { ...result, expectedSha: ctx.expectedSha });
    return result;
}

async function main() {
    const [phase, expected, root, ...extra] = process.argv.slice(2);
    const actions = new Map([["prepare", prepare], ["started", recordStarted], ["stopped", recordStopped], ["rebooted", recordRebooted]]);
    assert.ok(actions.has(phase) && expected && root && !extra.length,
        "Usage: node ci/agent-os-systemd-worker-evidence.js prepare|started|stopped|rebooted FULL_SOURCE_SHA PRIVATE_FIXTURE_DIR");
    console.log(JSON.stringify(await actions.get(phase)(prepareContext(expected, root)), null, 2));
}

if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { renderUnit };
