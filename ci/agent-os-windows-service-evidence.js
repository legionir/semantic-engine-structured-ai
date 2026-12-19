"use strict";

// Manual OPS-702 acceptance receipt for the fixed native SCM Worker fixture.
// This verifier does not install, start, stop or change a Windows service.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const { setTimeout: delay } = require("node:timers/promises");
const repo = path.resolve(__dirname, "..");
const serviceName = "AgentOsFixtureWorker";
const limits = { queryMs: 8000, pollCount: 60, pollMs: 250, fileBytes: 128 * 1024 * 1024 };
const query = "$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); $s=Get-CimInstance Win32_Service -Filter \"Name='AgentOsFixtureWorker'\"; if($null -eq $s){throw 'Fixture unit missing'}; " +
    "$p=if($s.ProcessId -gt 0){Get-CimInstance Win32_Process -Filter ('ProcessId=' + [int]$s.ProcessId)}; " +
    "[pscustomobject]@{Name=$s.Name;State=$s.State;StartName=$s.StartName;PathName=$s.PathName;ProcessId=$s.ProcessId;CreationDate=$p.CreationDate}|ConvertTo-Json -Compress";

function identify(record, expectedPath, account, wanted) {
    assert.equal(record?.Name, serviceName);
    assert.equal(record.State, wanted);
    assert.ok(typeof record.StartName === "string" && record.StartName.toLowerCase() === account.toLowerCase());
    assert.ok(account.includes("\\") && !/^(?:NT AUTHORITY|BUILTIN)\\/i.test(account));
    assert.equal(record.PathName, `"${expectedPath}"`);
    if (wanted === "Stopped") {
        assert.equal(record.ProcessId, 0);
        return null;
    }
    assert.ok(Number.isSafeInteger(record.ProcessId) && record.ProcessId > 0);
    assert.ok(typeof record.CreationDate === "string" && record.CreationDate.length > 0 && record.CreationDate.length <= 100);
    return { pid: record.ProcessId, creationDate: record.CreationDate };
}

function prepare(expected, directory, account) {
    assert.equal(process.platform, "win32");
    assert.match(expected, /^[a-f0-9]{40}$/);
    assert.match(account, /^(?:\.|[A-Za-z0-9-]+)\\[A-Za-z0-9_.-]+$/);
    assert.ok(process.env.SystemRoot && path.win32.isAbsolute(process.env.SystemRoot));
    const clean = () => {
        const git = (...args) => execFileSync("git.exe", args, { cwd: repo, timeout: limits.queryMs, encoding: "utf8", windowsHide: true }).trim();
        assert.equal(git("rev-parse", "HEAD"), expected);
        assert.equal(git("status", "--porcelain", "--untracked-files=all"), "");
    };
    clean();
    const root = fs.realpathSync(directory);
    assert.match(root, /^[A-Za-z]:\\[^"\r\n]+$/);
    const relative = path.relative(repo, root);
    assert.ok(path.isAbsolute(relative) || relative.startsWith(".." + path.sep), "Use a fixture directory outside the source checkout.");
    function childFile(name, isDir = false) {
        const target = path.join(root, name);
        assert.equal(fs.realpathSync(target), target);
        const item = fs.lstatSync(target);
        assert.ok(isDir ? item.isDirectory() : item.isFile());
        return target;
    }
    const image = childFile("agent-os-fixture-worker.exe"), node = childFile("node.exe"), entry = childFile("runtime/bin/agent-os-catalog.js");
    const store = childFile("store", true), work = childFile("work space", true), sample = path.join(root, "synthetic-service-card.json");
    function hash(file) {
        const info = fs.statSync(file);
        assert.ok(info.size > 0 && info.size <= limits.fileBytes);
        return createHash("sha256").update(fs.readFileSync(file)).digest("hex");
    }
    const fingerprints = () => [image, node, entry].map(hash);
    const powershell = path.join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    const child = { cwd: work, windowsHide: true, encoding: "utf8", timeout: limits.queryMs,
        env: { SystemRoot: process.env.SystemRoot, PATH: path.join(process.env.SystemRoot, "System32"), HOME: work, USERPROFILE: work,
            TEMP: work, TMP: work, AGENT_ENV_FILE: "none", AGENT_OS_VALIDATOR_MAX_PARALLEL: "1" } };
    const catalog = (...args) => JSON.parse(execFileSync(node, [entry, store, ...args], child));
    const q = () => JSON.parse(execFileSync(powershell, ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(query, "utf16le").toString("base64")], child));
    const save = (name, doc) => fs.writeFileSync(path.join(root, `evidence-${name}.json`), JSON.stringify(doc) + "\n", { flag: "wx", flush: true });
    const load = name => {
        const data = JSON.parse(fs.readFileSync(path.join(root, `evidence-${name}.json`), "utf8"));
        assert.equal(data.expected, expected);
        assert.deepEqual(data.images, fingerprints());
        return data;
    };
    return { root, expected, sample, store, identify: wanted => identify(q(), image, account, wanted), save, load, catalog, fingerprints, clean };
}

async function completed(ctx, task) {
    for (let i = 0; i < limits.pollCount; i++) {
        const row = ctx.catalog("trace", task);
        if (row.status === "completed") {
            assert.equal(row.attempts.length, 1);
            assert.equal(row.attempts[0].checkpointRecorded, true);
            assert.equal(row.attempts[0].outcome, "completed");
            return row.attempts[0].attemptId;
        }
        assert.ok(["queued", "running"].includes(row.status));
        await delay(limits.pollMs);
    }
    throw new Error("Timed out waiting for the fixed test Worker.");
}

async function main() {
    const [phase, expected, directory, account, ...extra] = process.argv.slice(2);
    assert.ok(["prepare", "started", "stopped", "restarted"].includes(phase) && expected && directory && account && !extra.length);
    const ctx = prepare(expected, directory, account);
    if (phase === "prepare") {
        ctx.identify("Stopped");
        assert.deepEqual(fs.readdirSync(ctx.store), []);
        fs.copyFileSync(path.join(repo, "docs", "agent-os", "example-card.json"), ctx.sample, fs.constants.COPYFILE_EXCL);
        const first = ctx.catalog("queue-validation", ctx.sample, "--request-id", "fixture-native-service-first").taskId;
        ctx.save(phase, { expected, images: ctx.fingerprints(), first });
    } else if (phase === "started") {
        const seed = ctx.load("prepare");
        const proc = ctx.identify("Running");
        const firstAttempt = await completed(ctx, seed.first);
        assert.deepEqual(ctx.identify("Running"), proc);
        ctx.save(phase, { ...seed, proc, firstAttempt });
    } else if (phase === "stopped") {
        const seed = ctx.load("started");
        ctx.identify("Stopped");
        const second = ctx.catalog("queue-validation", ctx.sample, "--request-id", "fixture-native-service-second").taskId;
        assert.notEqual(second, seed.first);
        assert.equal(ctx.catalog("trace", second).status, "queued");
        ctx.identify("Stopped");
        ctx.save(phase, { ...seed, second });
    } else {
        const seed = ctx.load("stopped");
        const proc = ctx.identify("Running");
        assert.notDeepEqual(proc, seed.proc, "A fresh managed invocation is required.");
        await completed(ctx, seed.second);
        assert.equal(await completed(ctx, seed.first), seed.firstAttempt);
        assert.deepEqual(ctx.identify("Running"), proc);
        ctx.save(phase, { ...seed, restarted: true });
    }
    ctx.clean();
    return { schemaVersion: 1, testedSha: expected, phase, platform: process.platform, kernelRelease: os.release(), serviceHostSha256: ctx.fingerprints()[0],
        result: phase === "restarted" ? "exact-native-fixture-service-start-stop-restart" : "intermediate-fixture-receipt",
        notExercised: ["console-ctrl-c", "graceful-stop", "guest-reboot", "worker-native-sandbox", "core-service", "production"] };
}

if (require.main === module) main().then(report => console.log(JSON.stringify(report, null, 2))).catch(() => {
    console.error("The exact fixture service phase was not verified. No acceptance was recorded.");
    process.exitCode = 1;
});
module.exports = { identify };
