"use strict";

// APP-306 pending target rehearsal. Use a named disposable Linux x64 guest
// with disconnected external networking. No user package code is executed.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { readInLinuxSandbox } = require("../agent/os/AppReadSandbox");

const repo = path.resolve(__dirname, "..");
const timeout = 10_000;

async function main() {
    const [expectedSha, ...extra] = process.argv.slice(2);
    assert.equal(extra.length, 0);
    assert.match(expectedSha ?? "", /^[a-f0-9]{40}$/);
    assert.equal(process.platform, "linux");
    assert.equal(process.arch, "x64");
    assert.ok(process.geteuid() > 0);
    const run = (bin, args, cwd = repo) => execFileSync(bin, args, { cwd, env: { PATH: "/usr/bin:/bin" }, encoding: "utf8", timeout }).trim();
    assert.match(run("/usr/bin/systemd-detect-virt", ["--vm"]), /^(?:microsoft|oracle|kvm|qemu|vmware)$/, "Use the approved full guest, not the host or WSL.");
    const checkSha = () => {
        assert.equal(run("git", ["rev-parse", "HEAD"]), expectedSha);
        assert.equal(run("git", ["status", "--porcelain", "--untracked-files=all"]), "");
    };
    checkSha();
    const root = fs.mkdtempSync("/tmp/agent-os-contained-read-");
    const handles = [];
    try {
        const owned = path.join(root, "own");
        const outside = path.join(root, "outside-fixture-canary");
        const helper = path.join(root, "approved-fixture-reader");
        fs.mkdirSync(owned, { mode: 0o700 });
        fs.writeFileSync(outside, "benign outside fixture bytes", { mode: 0o600 });
        const expected = Buffer.from("synthetic own bytes\n");
        fs.writeFileSync(path.join(owned, "note.txt"), expected, { mode: 0o600 });
        fs.writeFileSync(path.join(owned, "empty.txt"), "", { mode: 0o600 });
        fs.writeFileSync(path.join(owned, "too-large.txt"), Buffer.alloc(64 * 1024 + 1), { mode: 0o600 });
        fs.symlinkSync(outside, path.join(owned, "outside.txt"));
        run("/usr/bin/cc", ["-static", "-std=c11", "-O2", "-Wall", "-Wextra", "-Werror",
            "-DAGENT_OS_BWRAP_ENTRY", "-DAGENT_OS_BWRAP_FIXTURE", "-DAGENT_OS_OUTSIDE_TEST=" + JSON.stringify(outside),
            path.join(repo, "agent/os/native/app-root-read.c"), "-o", helper], root);
        fs.chmodSync(helper, 0o500);
        const rootFd = fs.openSync(owned, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW);
        const imageFd = fs.openSync(helper, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
        handles.push(rootFd, imageFd);
        const controller = new AbortController();
        const request = label => readInLinuxSandbox(rootFd, imageFd, label, controller.signal);
        assert.deepEqual(await request("note.txt"), { outcome: "read", bytes: expected },
            "The exact capsule failed. Do not bypass a missing kernel/bwrap feature or policy failure.");
        assert.deepEqual(await request("empty.txt"), { outcome: "read", bytes: Buffer.alloc(0) });
        assert.deepEqual(await request("missing.txt"), { outcome: "missing" });
        for (const label of ["outside.txt", "too-large.txt", "invalid/folder"]) assert.deepEqual(await request(label), { outcome: "denied" });
        assert.ok(!fs.existsSync(path.join(owned, "should-not-exist")), "The harmless in-capsule write probe remains blocked.");
        controller.abort();
        assert.deepEqual(await request("note.txt"), { outcome: "denied" });
        checkSha();
        return { schemaVersion: 1, testedSha: expectedSha, platform: process.platform, arch: process.arch, kernelRelease: os.release(),
            bubblewrap: run("/usr/bin/bwrap", ["--version"]),
            passed: ["isolated-fixed-reader", "only-read-only-own-root", "outside-fixture-not-visible", "socket-and-exec-refused",
                "readonly-file-syscall-policy", "bounded-reply", "already-cancelled-read-refused"],
            notExercised: ["general-executable-app", "issuer", "product-transport-revocation", "resource-saturation-and-crash-load", "windows"] };
    } finally {
        for (const fd of handles) fs.closeSync(fd);
        fs.rmSync(root, { recursive: true, force: true });
    }
}

if (require.main === module) main().then(report => console.log(JSON.stringify(report, null, 2))).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
});
