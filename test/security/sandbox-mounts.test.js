"use strict";

/* Plan S3: launch specs keep .git and .agent read-only inside the sandbox. */

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const SandboxProvider = require("../../agent/tools/process/SandboxProvider");

const results = [];

function test(name, fn) {
    try {
        fn();
        results.push(true);
        console.log(`  ok   ${name}`);
    } catch (error) {
        results.push(false);
        console.log(`  FAIL ${name}\n       ${error && error.stack || error}`);
    }
}

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "sandbox-mounts-")));
fs.mkdirSync(path.join(root, ".git"));


test("bwrap binds .git and .agent read-only after the writable workspace", () => {
    if (process.platform === "win32") return;
    const spec = SandboxProvider.bwrapLaunchSpec({ ctx: { root }, cwd: root, command: "true", platform: "linux" });
    const at = spec.args.indexOf("--bind");
    const ro = [];
    for (let i = at; i < spec.args.length; i += 1) {
        if (spec.args[i] === "--ro-bind") ro.push(spec.args[i + 1]);
    }
    assert.deepEqual(ro, [path.join(root, ".git"), path.join(root, ".agent")]);
    assert.ok(fs.existsSync(path.join(root, ".agent")), "a missing .agent is created so it can be protected");
});

test("docker mounts .git and .agent readonly over the workspace bind", () => {
    const spec = SandboxProvider.containerLaunchSpec({ mode: "docker", ctx: { root }, cwd: root, command: "true", uid: 1000, gid: 1000, platform: process.platform });
    const mounts = spec.args.filter((item, index) => spec.args[index - 1] === "--mount");
    assert.equal(mounts[0], `type=bind,source=${root},target=/workspace`);
    assert.ok(mounts.includes(`type=bind,source=${path.join(root, ".git")},target=/workspace/.git,readonly`), mounts.join("\n"));
    assert.ok(mounts.includes(`type=bind,source=${path.join(root, ".agent")},target=/workspace/.agent,readonly`), mounts.join("\n"));
});

test("a root that cannot be inspected adds no extra mount", () => {
    assert.deepEqual(SandboxProvider.protectedEntries(path.join(root, "missing", "deeper\0bad")), []);
});

fs.rmSync(root, { recursive: true, force: true });
console.log(`\n${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
