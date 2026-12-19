"use strict";

// Manual native Linux gate for the approved disposable guest. The only
// directories used by the publisher are fresh synthetic fixture directories.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { execFileSync, spawnSync } = require("node:child_process");
const { encodeInstallationTunings } = require("../agent/os/InstallationRestorePlan");
const { beginInstallationImage } = require("../agent/os/InstallationRestoreImage");
const { projectRootHash } = require("../agent/projects/ProjectRegistry");

const repo = path.resolve(__dirname, "..");
const native = path.join(repo, "agent/os/native/publish-installation-directory.c");
const fixtures = path.join(repo, "test/agent-os/fixtures");
const budget = 10_000;
const flags = fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW;
const cases = [
    { cut: 1, name: "pre-rename-target-sync-error", status: 4, signal: null, installed: false },
    { cut: 2, name: "process-killed-before-first-post-rename-sync", status: null, signal: "SIGKILL", installed: true },
    { cut: 3, name: "post-rename-target-sync-error", status: 6, signal: null, installed: true },
    { cut: 4, name: "post-rename-source-sync-error", status: 6, signal: null, installed: true },
];

function checkout(expectedSha) {
    assert.equal(process.platform, "linux", "Use the approved disposable Linux guest.");
    assert.match(expectedSha ?? "", /^[a-f0-9]{40}$/);
    const git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8", timeout: budget }).trim();
    assert.equal(git("rev-parse", "HEAD"), expectedSha);
    assert.equal(git("status", "--porcelain", "--untracked-files=all"), "");
}

function stage(directory, files) {
    const parents = new Set([directory]);
    for (const { name, bytes } of files) {
        const destination = path.join(directory, name);
        const parent = path.dirname(destination);
        fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
        for (let dir = parent; dir !== directory; dir = path.dirname(dir)) parents.add(dir);
        const fd = fs.openSync(destination, "wx", 0o600);
        try { fs.writeFileSync(fd, bytes); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    }
    for (const parent of [...parents].sort((a, b) => b.length - a.length)) {
        const fd = fs.openSync(parent, flags);
        try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    }
}

function runCut(top, spec) {
    const home = path.join(top, String(spec.cut));
    const from = path.join(home, "staging");
    const pending = path.join(from, ".agent-os-installation-staged");
    const target = path.join(home, "destination");
    const workspace = path.join(target, "workspaces", "alpha");
    const active = path.join(target, "installation");
    for (const dir of [pending, workspace]) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const sourceProjectId = "prj-old-alpha-00112233";
    const destinationProjectId = `prj-alpha-${projectRootHash(workspace)}`;
    const bytes = encodeInstallationTunings({ MAX_ITERATIONS: 23 }, [{ sourceProjectId, settings: { MAX_ITERATIONS: 17 } }]);
    const image = beginInstallationImage(bytes, createHash("sha256").update(bytes).digest("hex"), target,
        [{ sourceProjectId, destinationProjectId, destinationFolder: "alpha" }]);
    let files, review;
    try {
        files = image.files();
        stage(pending, files);
        review = image.reconciliationReview();
    } finally { image.close(); }
    const readback = () => JSON.parse(execFileSync(process.execPath, [path.join(fixtures, "installation-publication-readback.js"),
        target, JSON.stringify(review)], { cwd: home, env: {}, timeout: budget, encoding: "utf8" }));
    assert.deepEqual(readback(), { outcome: "not-present" });

    const helper = path.join(home, "fixture-publish");
    execFileSync("/usr/bin/cc", ["-std=c11", "-O2", "-Wall", "-Wextra", "-Werror", `-DCUT=${spec.cut}`, native,
        path.join(fixtures, "installation-publish-fault.c"), "-Wl,--wrap=fsync", "-o", helper],
    { cwd: home, timeout: budget, env: { PATH: "/usr/bin:/bin" } });
    const handles = [];
    let result;
    try {
        for (const dir of [from, target, pending]) handles.push(fs.openSync(dir, flags));
        result = spawnSync(helper, [], { cwd: home, env: {}, timeout: budget, encoding: "utf8", stdio: ["ignore", "pipe", "pipe", ...handles] });
    } finally { for (const fd of handles.reverse()) fs.closeSync(fd); }
    assert.ifError(result.error);
    assert.equal(result.signal, spec.signal, spec.name);
    assert.equal(result.status, spec.status, `${spec.name}; 5 means the required no-replace rename is unsupported.`);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, spec.cut === 3 ? "cut\nsource-sync\n" : "cut\n", "The selected internal cut must be reached.");

    // No resubmission, file repair, cleanup of the active generation, Core
    // startup, or authority change between publication and observation.
    const observed = readback();
    assert.deepEqual(observed, spec.installed ? { outcome: "verified-present", archiveSha256: review.archiveSha256,
        targetDigest: review.targetDigest, receiptSha256: review.receiptSha256, files: files.length } : { outcome: "not-present" });
    assert.equal(fs.existsSync(pending), !spec.installed);
    assert.equal(fs.existsSync(active), spec.installed);
    for (const { name, bytes } of files) assert.deepEqual(fs.readFileSync(path.join(spec.installed ? active : pending, name)), bytes);
    return { case: spec.name, exitStatus: result.status, signal: result.signal, readback: observed.outcome };
}

try {
    const [expectedSha, ...rest] = process.argv.slice(2);
    assert.equal(rest.length, 0, "Pass the full candidate SHA only.");
    checkout(expectedSha);
    const top = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "agent-os-publish-fault-")));
    try {
        const passed = cases.map(spec => runCut(top, spec));
        checkout(expectedSha);
        console.log(JSON.stringify({ schemaVersion: 1, testedSha: expectedSha, platform: process.platform, kernelRelease: os.release(),
            passed, notExercised: ["power-loss", "crash-inside-rename-syscall", "durable-independent-review-custody", "source-writer-custody", "managed-restore", "live-restore"] }, null, 2));
    } finally { fs.rmSync(top, { recursive: true, force: true }); }
} catch (error) {
    console.error(error.message);
    process.exitCode = 1;
}
