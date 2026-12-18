"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { once } = require("node:events");
const { execFileSync, fork, spawnSync } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const { test } = require("node:test");

const repo = path.resolve(__dirname, "..", "..");
const cli = path.join(repo, "bin", "agent-os-project-backup.js");
const marker = "SYNTHETIC-EXCLUDED-FIXTURE-VALUE";
const source = "prj-backup-origin";
const sibling = "prj-backup-sibling";

function write(file, data) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(data) + "\n", { mode: 0o600 });
}

function envFor(root) {
    const directories = Object.fromEntries(["STRUCTURED_AI_ROOT", "STRUCTURED_AI_DATA_HOME", "PROJECTS_ROOT", "WORKSPACE_ROOT"]
        .map(key => [key, path.join(root, key.toLowerCase())]));
    Object.values(directories).forEach(dir => fs.mkdirSync(dir, { recursive: true }));
    return { ...process.env, ...directories, AGENT_ENV_FILE: "none", PROJECT_FILE_ENABLED: "1" };
}

function fixture(t) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agent-os-project-backup-"));
    t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
    const env = envFor(root);
    const from = path.join(env.WORKSPACE_ROOT, "project α");
    const other = path.join(env.WORKSPACE_ROOT, "project β");
    const floor = path.join(from, ".agent", "project.json");
    const cap = path.join(env.STRUCTURED_AI_DATA_HOME, "projects", source, "project.json");
    const payload = { version: "1", name: marker, hooks: { command: marker },
        settings: { AGENT_TEMPERATURE: "0.2", MAX_ITERATIONS: 15, AGENT_API_KEY: marker, UNLISTED_SETTING: marker } };
    write(floor, payload);
    write(cap, { version: "1", settings: { MAX_ITERATIONS: "25", AGENT_VERBOSE: true, AGENT_CONSOLE_PASSWORD: marker } });
    write(path.join(from, "unrelated document.json"), { unrelated: marker });
    write(path.join(other, ".agent", "project.json"), { version: "1", settings: { MAX_ITERATIONS: 99 } });
    const seed = `const {registry}=require('./agent/projects'); for(let i=1;i<process.argv.length;i+=2) registry().register({id:process.argv[i],name:process.argv[i],rootPath:process.argv[i+1]});`;
    execFileSync(process.execPath, ["-e", seed, source, from, sibling, other], { cwd: repo, env });
    const archive = path.join(root, "private.agent-os-project-settings.json");
    const output = path.join(root, "restore-targets");
    fs.mkdirSync(output, { mode: 0o700 });
    function call(...args) {
        return spawnSync(process.execPath, [cli, ...args], { encoding: "utf8", env, cwd: repo });
    }
    return { root, env, from, other, floor, cap, archive, output, call };
}

function approved(result) {
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
}

test("exact two-layer export contains only canonical tunings, restores into a new workspace and leaves originals intact", t => {
    const { from, floor, cap, archive, output, call } = fixture(t);
    const beforeFloor = fs.readFileSync(floor);
    const beforeCap = fs.readFileSync(cap);
    const created = approved(call("export", source, archive));
    assert.equal(created.settingCount, 3);
    const raw = fs.readFileSync(archive, "utf8");
    assert(!raw.includes(marker) && !raw.includes(from) && !raw.includes("AGENT_API_KEY"));
    assert.deepEqual(JSON.parse(raw).payload.settings, { AGENT_TEMPERATURE: 0.2, AGENT_VERBOSE: true, MAX_ITERATIONS: 25 });
    const result = approved(call("verify", archive));
    assert.equal(result.checksum, created.checksum);
    const restored = approved(call("restore", output, archive));
    const installed = path.join(restored.restoredWorkspace, ".agent", "project.json");
    assert.equal(path.dirname(restored.restoredWorkspace), output);
    assert.deepEqual(JSON.parse(fs.readFileSync(installed, "utf8")), { version: "1", settings: JSON.parse(raw).payload.settings });
    if (process.platform !== "win32") {
        assert.equal(fs.statSync(archive).mode & 0o777, 0o600);
        assert.equal(fs.statSync(installed).mode & 0o777, 0o600);
    }
    assert.deepEqual(fs.readFileSync(floor), beforeFloor);
    assert.deepEqual(fs.readFileSync(cap), beforeCap);
    assert.notEqual(call("export", source, archive).status, 0);
    assert.equal(fs.readFileSync(archive, "utf8"), raw);
});

test("no default-project fallback or publication from a damaged profile, invalid override or damaged archive", t => {
    const { floor, cap, archive, output, call } = fixture(t);
    const noProject = call("export", "missing-fixture", archive);
    assert.match(noProject.stderr, /PROJECT_REQUIRED/);
    assert.equal(fs.existsSync(archive), false);
    const original = fs.readFileSync(cap);
    fs.writeFileSync(cap, "Incomplete fixture profile", "utf8");
    assert.match(call("export", source, archive).stderr, /PROFILE_INVALID/);
    assert.equal(fs.existsSync(archive), false);
    write(cap, { version: "1", settings: { MAX_ITERATIONS: marker } });
    const invalid = call("export", source, archive);
    assert.match(invalid.stderr, /TUNING_INVALID/);
    assert(!invalid.stderr.includes(marker));
    assert.equal(fs.existsSync(archive), false);
    fs.writeFileSync(cap, original);
    approved(call("export", source, archive));
    const corrupt = fs.readFileSync(archive, "utf8").replace('"MAX_ITERATIONS":25', '"MAX_ITERATIONS":26');
    fs.writeFileSync(archive, corrupt, "utf8");
    assert.notEqual(call("restore", output, archive).status, 0);
    assert.deepEqual(fs.readdirSync(output), []);
    assert(fs.existsSync(floor));
    fs.unlinkSync(archive);
    fs.renameSync(path.dirname(path.dirname(floor)), path.join(output, "old-workspace"));
    assert.match(call("export", source, archive).stderr, /PROJECT_REQUIRED/);
    assert.equal(fs.existsSync(archive), false);
});

test("a valid project edit between the two source reads prevents publication", t => {
    const { env, cap, archive } = fixture(t);
    const change = path.join(__dirname, "fixtures", "project-settings-export-change.js");
    execFileSync(process.execPath, [change, cap, source, archive], { cwd: repo, env, timeout: 10_000 });
    assert.equal(fs.existsSync(archive), false);
    assert.equal(JSON.parse(fs.readFileSync(cap, "utf8")).settings.MAX_ITERATIONS, 47);
});

test("interrupting the actual restore before publication leaves no active project profile", { skip: process.platform === "win32", timeout: 12_000 }, async t => {
    const { env, archive, output, call } = fixture(t);
    approved(call("export", source, archive));
    const fixtureScript = path.join(__dirname, "fixtures", "project-settings-restore-crash.js");
    const child = fork(fixtureScript, [output, archive], { env, stdio: ["ignore", "ignore", "ignore", "ipc"] });
    const exited = once(child, "exit");
    t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL"); });
    const workspace = await Promise.race([once(child, "message").then(([item]) => item), exited.then(() => null)]);
    assert(workspace && path.dirname(workspace) === output);
    assert.equal(child.kill("SIGKILL"), true);
    await exited;
    assert.equal(fs.existsSync(path.join(workspace, ".agent", "project.json")), false);
    assert(fs.existsSync(path.join(workspace, ".agent", ".profile-staged")));
    assert.notEqual(approved(call("restore", output, archive)).restoredWorkspace, workspace);
});

test("fresh loopback Core uses restored settings as project overrides and keeps sibling settings isolated", async t => {
    const { root, archive, output, other, call } = fixture(t);
    approved(call("export", source, archive));
    const { restoredWorkspace } = approved(call("restore", output, archive));
    process.env.STRUCTURED_AI_ROOT = path.join(root, "fresh-system");
    process.env.PROJECTS_ROOT = path.join(root, "fresh-projects");
    process.env.PROJECT_FILE_ENABLED = "1";
    const { bootApp } = require("../../ci/visual/harness");
    const key = randomUUID();
    const app = await bootApp(key);
    try {
        const { registry } = require("../../agent/projects");
        registry().register({ id: "prj-restored", rootPath: restoredWorkspace, name: "Restored fixture" });
        registry().register({ id: sibling, rootPath: other, name: "Sibling fixture" });
        async function settings(projectId) {
            const resp = await fetch(`${app.base}/api/projects/${projectId}/configuration-summary`, { headers: { authorization: "Bearer " + key } });
            assert.equal(resp.status, 200);
            const value = await resp.json();
            assert.equal(value.project_id, projectId);
            return new Map(value.settings.map(row => [row.key, row]));
        }
        const restored = await settings("prj-restored");
        assert.deepEqual(restored.get("MAX_ITERATIONS"), { key: "MAX_ITERATIONS", value: 25, source: "project", layer: "project" });
        assert.equal(restored.get("AGENT_TEMPERATURE").value, 0.2);
        assert.equal(restored.get("AGENT_VERBOSE").value, true);
        assert.equal((await settings(sibling)).get("MAX_ITERATIONS").value, 99);
    } finally { await app.close(); }
});
