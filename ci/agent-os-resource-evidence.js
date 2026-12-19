"use strict";

// OPS-705 manual Linux reference run. Measures the existing finite manifest
// corpus under a separately configured fixture cgroup; changes no host limits.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync, spawnSync } = require("node:child_process");

const repo = path.resolve(__dirname, "..");
const cgroupRoot = "/sys/fs/cgroup";
const acceptedCounterKeys = Object.freeze({
    "cpu.stat": ["usage_usec", "nr_throttled", "throttled_usec"], "memory.events": ["high", "max", "oom", "oom_kill"], "pids.events": ["max"]
});
const noAmbient = { PATH: "/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin" };
const maxRuntime = 180_000;
const cgroupV2 = 0x63677270;

function finiteNumber(text) {
    if (text === "max") return null;
    assert.match(text, /^(0|[1-9][0-9]*)$/);
    const value = Number(text);
    assert.ok(Number.isSafeInteger(value));
    return value;
}

function cgroupDirectories(raw) {
    const all = raw.trimEnd().split("\n");
    assert.equal(all.length, 1, "A visible, unified Linux cgroup v2 hierarchy is required.");
    assert.ok(all[0].startsWith("0::/"));
    const rest = all[0].slice(4);
    const components = rest === "" ? [] : rest.split("/");
    assert.ok(components.length <= 32 && components.every(name => /^[a-zA-Z0-9:@._-]{1,128}$/.test(name) && name !== "." && name !== ".."));
    return Array.from({ length: components.length + 1 }, (_, n) => path.join(cgroupRoot, ...components.slice(0, n)));
}

const min = (a, b) => a === null ? b : b === null ? a : Math.min(a, b);
function budget(directories, read) {
    let memoryBytes = null, processSlots = null, cpu = null;
    for (const directory of directories) {
        const [quotaText, periodText, ...extra] = read(directory, "cpu.max").trim().split(/\s+/);
        assert.equal(extra.length, 0);
        const quotaMicros = finiteNumber(quotaText);
        const periodMicros = finiteNumber(periodText);
        assert.ok(periodMicros > 0 && (quotaMicros === null || quotaMicros > 0));
        if (quotaMicros !== null && (cpu === null || quotaMicros / periodMicros < cpu.quotaMicros / cpu.periodMicros)) cpu = { quotaMicros, periodMicros };
        memoryBytes = min(memoryBytes, finiteNumber(read(directory, "memory.max").trim()));
        processSlots = min(processSlots, finiteNumber(read(directory, "pids.max").trim()));
    }
    return { cpu, memoryBytes, processSlots };
}

function counters(directory, read) {
    return Object.fromEntries(Object.entries(acceptedCounterKeys).map(([file, keys]) => {
        const picked = {};
        for (const line of read(directory, file).trim().split("\n")) {
            const [key, value, ...extra] = line.split(/\s+/);
            if (!keys.includes(key)) continue;
            assert.ok(!extra.length && !Object.hasOwn(picked, key));
            picked[key] = finiteNumber(value);
            assert.notEqual(picked[key], null);
        }
        return [file, Object.fromEntries(keys.map(key => [key, picked[key] ?? null]))];
    }));
}

function changes(before, after) {
    return Object.fromEntries(Object.entries(before).map(([file, entries]) => [file, Object.fromEntries(Object.entries(entries).map(([key, start]) => {
        const end = after[file][key];
        if (start === null || end === null) return [key, null];
        assert.ok(end >= start, "A kernel counter was reset during the measurement.");
        return [key, end - start];
    }))]));
}

function readKernel(directory, file) {
    try { return fs.readFileSync(path.join(directory, file), "utf8"); }
    catch (error) {
        // Linux exposes controller limits on non-root cgroups. A missing
        // control at the mount root is not evidence of a finite limit.
        if (directory === cgroupRoot && error.code === "ENOENT") {
            if (file === "cpu.max") return "max 100000";
            if (file === "memory.max" || file === "pids.max") return "max";
        }
        throw error;
    }
}

function main() {
    const [expected, runner, ...extra] = process.argv.slice(2);
    assert.match(expected ?? "", /^[a-f0-9]{40}$/);
    assert.match(runner ?? "", /^[a-z0-9][a-z0-9-]{0,31}$/);
    assert.equal(extra.length, 0);
    assert.ok(process.platform === "linux" && process.geteuid() !== 0);
    assert.equal(spawnSync("/usr/bin/systemd-detect-virt", ["--container"], { env: noAmbient, timeout: 5000 }).status, 1, "Use the approved full reference guest.");
    assert.equal(fs.statfsSync(cgroupRoot).type, cgroupV2, "A real cgroup v2 control filesystem is required.");
    const git = (...args) => execFileSync("git", args, { cwd: repo, env: noAmbient, encoding: "utf8", timeout: 5000 }).trim();
    const checked = () => {
        assert.equal(git("rev-parse", "HEAD"), expected);
        assert.equal(git("status", "--porcelain", "--untracked-files=all"), "");
    };
    checked();
    const dirs = cgroupDirectories(fs.readFileSync("/proc/self/cgroup", "utf8"));
    const visibleLimits = budget(dirs, readKernel);
    assert.ok(visibleLimits.cpu && visibleLimits.memoryBytes > 0 && visibleLimits.processSlots > 0,
        "The fixture must already be confined by finite CPU, memory and task budgets.");
    const before = counters(dirs.at(-1), readKernel);
    const measured = JSON.parse(execFileSync("/usr/bin/bash", [path.join(repo, "ci", "test-network.sh"), process.execPath,
        path.join(repo, "ci", "agent-os-daemon-benchmark.js")], { cwd: repo, env: { ...noAmbient, AGENT_ENV_FILE: "none" },
        encoding: "utf8", timeout: maxRuntime, maxBuffer: 4 * 1024 * 1024 }));
    assert.deepEqual(cgroupDirectories(fs.readFileSync("/proc/self/cgroup", "utf8")), dirs);
    assert.deepEqual(budget(dirs, readKernel), visibleLimits);
    assert.equal(measured.commit, expected);
    assert.equal(measured.kind, "agent-os-local-standalone-daemon-benchmark");
    assert.equal(measured.measurements.length, 4);
    checked();
    return { schemaVersion: 1, testedSha: expected, operatorRunnerLabel: runner, platform: process.platform, architecture: process.arch,
        kernelRelease: os.release(), visibleCpuCount: os.availableParallelism(), physicalMemoryBytesReportedByOs: os.totalmem(),
        visibleLimits, eventsSinceStart: changes(before, counters(dirs.at(-1), readKernel)), benchmark: measured,
        excludes: ["production-quota-recommendation", "forced-memory-pressure", "disk-quota", "app-runtime", "windows"] };
}

if (require.main === module) {
    try { console.log(JSON.stringify(main(), null, 2)); }
    catch { console.error("Reference budget fixture did not pass. Check the named guest, exact source, cgroup v2 budgets and standard benchmark prerequisites."); process.exitCode = 1; }
}
module.exports = { cgroupDirectories, budget, counters, changes };
