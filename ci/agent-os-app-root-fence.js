"use strict";

// Manual Linux kernel check for the unmounted APP-305 root reader. Does not
// run App code, install a file, mount a filesystem or grant a principal.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync, spawnSync } = require("node:child_process");

const repo = path.resolve(__dirname, "..");
const budget = 10_000;
const source = path.join(repo, "agent", "os", "native", "app-root-read.c");

function requireClean(expected) {
    assert.equal(process.platform, "linux", "Use the named disposable Linux guest.");
    assert.match(expected ?? "", /^[a-f0-9]{40}$/);
    const git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8", timeout: budget }).trim();
    assert.equal(git("rev-parse", "HEAD"), expected);
    assert.equal(git("status", "--porcelain", "--untracked-files=all"), "");
}

function check(expected) {
    requireClean(expected);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-os-root-fence-"));
    let rootFd;
    try {
        const elf = path.join(dir, "fixed-app-root-read");
        const root = path.join(dir, "app-root");
        const sibling = path.join(dir, "sibling");
        fs.mkdirSync(root, { mode: 0o700 });
        fs.mkdirSync(sibling, { mode: 0o700 });
        execFileSync("/usr/bin/cc", ["-std=c11", "-O2", "-Wall", "-Wextra", "-Werror", source, "-o", elf], { cwd: dir, env: { PATH: "/usr/bin:/bin" }, timeout: budget });
        const put = (area, name, value) => fs.writeFileSync(path.join(area, name), value, { mode: 0o600 });
        const allowed = Buffer.from("synthetic own data\n", "utf8");
        put(root, "note.txt", allowed);
        put(root, "empty.txt", "");
        put(root, "large.txt", Buffer.alloc(64 * 1024 + 1));
        put(sibling, "note.txt", "synthetic other data");
        put(root, "wide-mode.txt", "not an owner-only item");
        fs.chmodSync(path.join(root, "wide-mode.txt"), 0o644);
        fs.mkdirSync(path.join(root, "directory"));
        fs.symlinkSync(path.join(sibling, "note.txt"), path.join(root, "alias.txt"));
        fs.linkSync(path.join(sibling, "note.txt"), path.join(root, "shared.txt"));
        execFileSync("/usr/bin/mkfifo", [path.join(root, "fifo")], { timeout: budget });
        rootFd = fs.openSync(root, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW);
        function read(label, status, reply = Buffer.alloc(0), withRoot = true) {
            const child = spawnSync(elf, [label], { cwd: sibling, env: {}, timeout: 2000, maxBuffer: 96 * 1024,
                stdio: withRoot ? ["ignore", "pipe", "pipe", rootFd] : ["ignore", "pipe", "pipe"] });
            assert.ifError(child.error);
            assert.equal(child.signal, null);
            assert.equal(child.status, status, status === 0 ? "Expected supported Linux openat2 and a readable own item, with no fallback." : "Unexpected root read disposition.");
            assert.deepEqual(child.stdout, reply);
            assert.equal(child.stderr.length, 0, "No path, label or operating-system details are disclosed.");
        }
        read("note.txt", 0, allowed);
        read("empty.txt", 0);
        read("missing", 3);
        for (const item of ["alias.txt", "shared.txt", "directory", "fifo", "large.txt", "wide-mode.txt", "nested/note.txt", "invalid.label.txt"]) read(item, 4);
        read("note.txt", 4, undefined, false);
        assert.equal(fs.readFileSync(path.join(sibling, "note.txt"), "utf8"), "synthetic other data");
        requireClean(expected);
        return { schemaVersion: 1, testedSha: expected, platform: process.platform, kernelRelease: os.release(), arch: process.arch,
            passed: ["fd-bound-single-leaf", "valid-and-empty-read", "authorized-absence", "unexpected-type-and-alias-refusal",
                "bounded-reply", "no-root-no-read"],
            notExercised: ["installation-identity-issuer", "app-process-containment", "mount-namespace-attestation", "revocation-and-audit", "windows"] };
    } finally {
        if (rootFd !== undefined) fs.closeSync(rootFd);
        fs.rmSync(dir, { recursive: true, force: true });
    }
}

if (require.main === module) {
    try {
        const [expected, ...rest] = process.argv.slice(2);
        assert.equal(rest.length, 0, "Pass the full candidate SHA only.");
        console.log(JSON.stringify(check(expected), null, 2));
    } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
    }
}
