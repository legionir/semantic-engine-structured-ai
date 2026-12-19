"use strict";

// Explicit operator evidence runner for the separately approved full Linux
// guest. All writes are disposable fixture files, never an installed system.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { execFileSync, spawnSync } = require("node:child_process");
const root = fs.realpathSync(path.resolve(__dirname, ".."));

function run(expectedSha) {
    const interfaces = Object.values(os.networkInterfaces()).flat();
    assert.equal(process.platform, "linux");
    assert.match(expectedSha || "", /^[a-f0-9]{40}(?![\s\S])/);
    assert.equal(process.argv.length, 3);
    assert.ok(interfaces.length && interfaces.every(item => item.internal) && interfaces.some(item => item.address === "127.0.0.1"));
    const git = (...args) => execFileSync("git", args, { cwd: root, timeout: 6000, encoding: "utf8" }).trim();
    function clean() {
        assert.equal(git("rev-parse", "HEAD"), expectedSha);
        assert.equal(git("status", "--porcelain", "--untracked-files=all"), "");
    }
    clean();
    const report = spawnSync(process.execPath, [path.join(root, "test/agent-os/restored-core-reattachment.test.js"), root, "--native-publish"],
        { cwd: root, env: { PATH: "/usr/bin:/bin", HOME: "/nonexistent", AGENT_ENV_FILE: "none" }, timeout: 60_000, encoding: "utf8" });
    assert.ifError(report.error);
    assert.equal(report.status, 0);
    assert.match(report.stdout, /^# tests 1$/m);
    assert.match(report.stdout, /^# pass 1$/m);
    assert.match(report.stdout, /^# skipped 0$/m);
    clean();
    return { schemaVersion: 1, testedSha: expectedSha, platform: process.platform, kernel: os.release(), node: process.version,
        passed: ["no active image before interrupted publication dispatch", "real native no-replace publication with lost supervisor acknowledgement",
            "independent exact readback", "standalone registrations only after Core stop", "typed settings survive forced idle Core exit and restart"],
        excluded: ["actual cold source and cross-writer custody", "crash inside rename or storage power loss", "managed Console projects",
            "managed service", "active work recovery", "production registration, publication or deployment"] };
}

if (require.main === module) {
    try { console.log(JSON.stringify(run(process.argv[2]), null, 2)); }
    catch { console.error("The native restored-Core fixture did not pass. No acceptance report was produced."); process.exitCode = 1; }
}
