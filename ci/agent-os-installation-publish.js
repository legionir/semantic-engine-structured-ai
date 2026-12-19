"use strict";

// Manual Linux filesystem gate. No service, publication host, production
// store, root access, or deployment is required or used.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { execFileSync, spawnSync } = require("node:child_process");
const { KIND } = require("../agent/os/InstallationRestorePlan");
const { beginInstallationImage } = require("../agent/os/InstallationRestoreImage");

const repo = path.resolve(__dirname, "..");
const budget = 10_000;
const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");
const stageName = ".agent-os-installation-staged";
const flags = fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW;

function checkout(expectedSha) {
    assert.equal(process.platform, "linux", "Use the named disposable Linux guest.");
    assert.match(expectedSha ?? "", /^[a-f0-9]{40}$/);
    const git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8", timeout: budget }).trim();
    assert.equal(git("rev-parse", "HEAD"), expectedSha);
    assert.equal(git("status", "--porcelain", "--untracked-files=all"), "");
}

function run(expectedSha) {
    checkout(expectedSha);
    const top = fs.mkdtempSync(path.join(os.tmpdir(), "agent-os-restore-publish-"));
    const handles = [];
    let image;
    try {
        const pending = path.join(top, stageName);
        const target = path.join(top, "target");
        const finished = path.join(target, "installation");
        fs.mkdirSync(target, { mode: 0o700 });
        fs.mkdirSync(path.join(target, "workspaces"), { mode: 0o700 });
        const data = { MAX_ITERATIONS: 21 };
        const payload = { version: 1, kind: KIND, components: [{ kind: "core-tunings", version: 1, data, sha256: sha256(JSON.stringify(data)) }] };
        const wire = Buffer.from(JSON.stringify({ sha256: sha256(JSON.stringify(payload)), payload }) + "\n");
        image = beginInstallationImage(wire, sha256(wire), target, []);
        const stagedFiles = image.files();
        const record = image.reconciliationReview();
        const readback = () => JSON.parse(execFileSync(process.execPath, [path.join(repo, "test/agent-os/fixtures/installation-publication-readback.js"),
            target, JSON.stringify(record)], { cwd: top, env: {}, timeout: budget, encoding: "utf8" }));
        function fillStage() {
            fs.mkdirSync(pending, { mode: 0o700 });
            for (const { name, bytes } of stagedFiles) {
                const fd = fs.openSync(path.join(pending, name), "wx", 0o600);
                try { fs.writeFileSync(fd, bytes); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
            }
        }
        fillStage();
        image.recheck();
        assert.ok(!fs.existsSync(finished), "A staged image is not a published installation.");
        assert.deepEqual(readback(), { outcome: "not-present" });
        const helper = path.join(top, "fixed-publish");
        execFileSync("/usr/bin/cc", ["-std=c11", "-O2", "-Wall", "-Wextra", "-Werror", path.join(repo, "agent/os/native/publish-installation-directory.c"),
            "-o", helper], { cwd: top, timeout: budget, env: { PATH: "/usr/bin:/bin" } });
        const openDir = dir => { const fd = fs.openSync(dir, flags); handles.push(fd); return fd; };
        const [from, to, pinned] = [top, target, pending].map(openDir);
        function publish(stageFd, expected) {
            const child = spawnSync(helper, [], { cwd: top, env: {}, timeout: budget, stdio: ["ignore", "pipe", "pipe", from, to, stageFd] });
            assert.ifError(child.error);
            assert.equal(child.signal, null);
            assert.equal(child.status, expected, "Unexpected publish result (5 is unsupported, 6 requires manual reconciliation)." );
            assert.equal(child.stdout.length + child.stderr.length, 0);
        }
        fs.renameSync(pending, path.join(top, "old-stage"));
        fillStage();
        publish(pinned, 4);
        assert.ok(!fs.existsSync(finished));
        fs.rmSync(pending, { recursive: true });
        fs.renameSync(path.join(top, "old-stage"), pending);
        publish(pinned, 0);
        image.close();
        assert.deepEqual(readback(), { outcome: "verified-present", archiveSha256: record.archiveSha256,
            targetDigest: record.targetDigest, receiptSha256: record.receiptSha256, files: stagedFiles.length });
        assert.ok(!fs.existsSync(pending));
        for (const { name, bytes } of stagedFiles) assert.deepEqual(fs.readFileSync(path.join(finished, name)), bytes);
        fillStage();
        const duplicate = openDir(pending);
        assert.ok(fs.existsSync(pending));
        publish(duplicate, 3);
        for (const { name, bytes } of stagedFiles) assert.deepEqual(fs.readFileSync(path.join(finished, name)), bytes);
        assert.ok(fs.existsSync(pending), "A refused collision never consumes the staged image.");
        checkout(expectedSha);
        return { schemaVersion: 1, testedSha: expectedSha, platform: process.platform, kernelRelease: os.release(),
            passed: ["stage-not-active", "stale-stage-refusal", "kernel-no-replace-publication", "published-bytes-match-review", "independent-exact-publication-readback", "second-publication-refused"],
            notExercised: ["cross-writer-quiescence", "interruption-and-power-loss-recovery", "restored-core-restart", "windows", "live-restore"] };
    } finally {
        image?.close();
        for (const fd of handles) fs.closeSync(fd);
        fs.rmSync(top, { recursive: true, force: true });
    }
}

if (require.main === module) {
    try {
        const [expected, ...rest] = process.argv.slice(2);
        assert.equal(rest.length, 0, "Pass the full candidate SHA only.");
        console.log(JSON.stringify(run(expected), null, 2));
    } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
    }
}
