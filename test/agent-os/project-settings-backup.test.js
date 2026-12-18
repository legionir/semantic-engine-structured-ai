"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { once } = require("node:events");
const { execFileSync, fork, spawnSync } = require("node:child_process");
const { randomUUID, randomBytes, createHash, createCipheriv, hkdfSync } = require("node:crypto");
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
    const sealed = path.join(root, "private.agent-os-project-settings.aosenc");
    function callSealed(key, ...args) {
        return spawnSync(process.execPath, [cli, ...args, "--key-stdin"], { input: key, encoding: "utf8", env, cwd: repo, timeout: 8000 });
    }
    return { root, env, from, other, floor, cap, archive, output, sealed, call, callSealed };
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

test("the reviewed plaintext CLI rejects a valid different project's backup before creating a workspace", t => {
    const { archive, output, call } = fixture(t);
    approved(call("export", source, archive));
    const initial = approved(call("verify", archive));
    assert.equal(initial.fileSha256, createHash("sha256").update(fs.readFileSync(archive)).digest("hex"));
    const other = path.join(path.dirname(archive), "other.agent-os-project-settings.json");
    approved(call("export", sibling, other));
    fs.renameSync(other, archive);
    const swapped = call("restore", output, archive, "--expect-file-sha256", initial.fileSha256);
    assert.equal(swapped.status, 1);
    assert.match(swapped.stderr, /^OS_BACKUP_REVIEW:/);
    assert.deepEqual(fs.readdirSync(output), []);
    const checked = approved(call("verify", archive));
    assert.notEqual(checked.fileSha256, initial.fileSha256);
    assert.equal(checked.sourceProjectId, sibling);
    const restored = approved(call("restore", output, archive, "--expect-file-sha256", checked.fileSha256));
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(restored.restoredWorkspace, ".agent", "project.json"))),
        { version: "1", settings: { MAX_ITERATIONS: 99 } });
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

const linuxOnly = { skip: process.platform !== "linux" && "Encrypted preview is supported on Linux only" };
const digest = bytes => createHash("sha256").update(bytes).digest("hex");

test("encrypted export seals the exact allowlist and restores only an explicitly verified fresh workspace", linuxOnly, t => {
    const { root, floor, cap, sealed, output, call, callSealed } = fixture(t);
    const key = randomBytes(32);
    const sourceBefore = [fs.readFileSync(floor), fs.readFileSync(cap)];
    const created = approved(callSealed(key, "export-sealed", source, sealed));
    assert.equal(created.settingCount, 3);
    assert.equal(created.encryption, "AES-256-GCM/HKDF-SHA256-v1");
    const expected = fs.readFileSync(sealed);
    assert.equal(digest(expected), created.checksum);
    assert.equal(fs.statSync(sealed).mode & 0o777, 0o600);
    for (const secret of [marker, source, root, "AGENT_TEMPERATURE", "AGENT_API_KEY", "MAX_ITERATIONS"]) {
        assert(!expected.includes(secret));
    }
    assert(!expected.includes(key));
    assert.deepEqual(approved(callSealed(key, "verify-sealed", sealed)), created);
    const copy = path.join(root, "second.agent-os-project-settings.aosenc");
    const independentlySealed = approved(callSealed(key, "export-sealed", source, copy));
    assert.notEqual(independentlySealed.checksum, created.checksum);
    assert(!expected.equals(fs.readFileSync(copy)));
    assert.match(callSealed(key, "restore-sealed", output, copy, "--expect-sha256", created.checksum).stderr, /SEALED_REVIEW/);
    assert.deepEqual(fs.readdirSync(output), []);
    assert.equal(callSealed(key, "restore-sealed", output, sealed).status, 2);
    assert.notEqual(call("verify", sealed).status, 0);
    const restored = approved(callSealed(key, "restore-sealed", output, sealed, "--expect-sha256", created.checksum));
    assert.equal(path.dirname(restored.restoredWorkspace), output);
    const file = path.join(restored.restoredWorkspace, ".agent", "project.json");
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { version: "1", settings: { AGENT_TEMPERATURE: 0.2, AGENT_VERBOSE: true, MAX_ITERATIONS: 25 } });
    assert.equal(fs.existsSync(path.join(restored.restoredWorkspace, ".agent", ".profile-staged")), false);
    assert.notEqual(callSealed(key, "export-sealed", source, sealed).status, 0);
    assert.deepEqual(fs.readFileSync(sealed), expected);
    assert.deepEqual([fs.readFileSync(floor), fs.readFileSync(cap)], sourceBefore);
    assert.equal(fs.readdirSync(root).some(name => name.startsWith(".agent-os-backup-")), false);
    const { openSealed, seal } = require("../../agent/os/ProjectTuningEncryption");
    const selected = openSealed(sealed, key).payload;
    assert.deepEqual(Object.keys(selected).sort(), ["bundleVersion", "kind", "profileVersion", "settings", "sourceProjectId"].sort());
    assert(!JSON.stringify(selected).includes(marker));
    const unexpected = path.join(root, "valid-crypto-invalid-content.agent-os-project-settings.aosenc");
    const disallowed = seal({ ...selected, settings: { ...selected.settings, UNLISTED_SETTING: marker } }, key);
    fs.writeFileSync(unexpected, disallowed);
    const refused = callSealed(key, "restore-sealed", output, unexpected, "--expect-sha256", digest(disallowed));
    assert.match(refused.stderr, /BACKUP_INVALID/);
    assert(!refused.stderr.includes(marker));
    assert.deepEqual(fs.readdirSync(output), [path.basename(restored.restoredWorkspace)]);
});

test("wrong keys, ciphertext changes, unsafe destinations and other formats produce nothing", linuxOnly, t => {
    const { root, archive, sealed, output, call, callSealed } = fixture(t);
    const key = randomBytes(32), wrong = randomBytes(32);
    for (const bad of [Buffer.alloc(0), key.subarray(0, 31), Buffer.concat([key, Buffer.from("\n")])]) {
        assert.match(callSealed(bad, "export-sealed", source, sealed).stderr, /OS_PROJECT_SETTINGS_KEY/);
        assert.equal(fs.existsSync(sealed), false);
    }
    assert.match(callSealed(key, "export-sealed", "fixture-not-registered", sealed).stderr, /PROJECT_REQUIRED/);
    assert.equal(fs.existsSync(sealed), false);
    const notPrivate = path.join(root, "shared");
    fs.mkdirSync(notPrivate, { mode: 0o755 });
    assert.match(callSealed(key, "export-sealed", source, path.join(notPrivate, path.basename(sealed))).stderr, /SEALED_DESTINATION/);
    assert.deepEqual(fs.readdirSync(notPrivate), []);
    const created = approved(callSealed(key, "export-sealed", source, sealed));
    const bytes = fs.readFileSync(sealed);
    const no = (file, keyValue) => {
        const check = callSealed(keyValue, "verify-sealed", file);
        const attempted = callSealed(keyValue, "restore-sealed", output, file, "--expect-sha256", created.checksum);
        assert.match(check.stderr, /SEALED_INVALID/);
        assert.equal(check.stderr, attempted.stderr);
        assert.equal(check.stdout, "");
        assert.equal(attempted.stdout, "");
        assert(!attempted.stderr.includes(marker) && !attempted.stderr.includes(source) && !attempted.stderr.includes(root));
        assert.deepEqual(fs.readdirSync(output), []);
    };
    no(sealed, wrong);
    const damaged = path.join(root, "damaged.agent-os-project-settings.aosenc");
    for (const index of [0, 34, 64, 83, bytes.length - 1]) {
        const changed = Buffer.from(bytes);
        changed[index] ^= 1;
        fs.writeFileSync(damaged, changed);
        no(damaged, key);
    }
    fs.writeFileSync(damaged, bytes.subarray(0, -1));
    no(damaged, key);
    approved(call("export", source, archive));
    fs.copyFileSync(archive, damaged);
    no(damaged, key);
    const link = path.join(root, "link.agent-os-project-settings.aosenc");
    fs.symlinkSync(sealed, link);
    no(link, key);
    assert.match(callSealed(key, "restore-sealed", notPrivate, sealed, "--expect-sha256", created.checksum).stderr, /SEALED_DESTINATION/);
    assert.deepEqual(fs.readdirSync(notPrivate), []);
    assert.deepEqual(fs.readFileSync(sealed), bytes);
});


test("an interrupted encrypted restore never activates a partial profile", { ...linuxOnly, timeout: 12_000 }, async t => {
    const { env, sealed, output, callSealed } = fixture(t);
    const key = randomBytes(32);
    const { checksum } = approved(callSealed(key, "export-sealed", source, sealed));
    const fixtureScript = path.join(__dirname, "fixtures", "project-settings-restore-crash.js");
    const child = fork(fixtureScript, [output, sealed, checksum], { env, stdio: ["pipe", "ignore", "ignore", "ipc"] });
    const exited = once(child, "exit");
    t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL"); });
    child.stdin.end(key);
    const workspace = await Promise.race([once(child, "message").then(([item]) => item), exited.then(() => null)]);
    assert(workspace && path.dirname(workspace) === output);
    assert.equal(child.kill("SIGKILL"), true);
    await exited;
    const staged = path.join(workspace, ".agent", ".profile-staged");
    assert.equal(fs.statSync(staged).mode & 0o777, 0o600);
    assert.equal(fs.existsSync(path.join(workspace, ".agent", "project.json")), false);
    assert.deepEqual(JSON.parse(fs.readFileSync(staged, "utf8")).settings, { AGENT_TEMPERATURE: 0.2, AGENT_VERBOSE: true, MAX_ITERATIONS: 25 });
    assert.notEqual(approved(callSealed(key, "restore-sealed", output, sealed, "--expect-sha256", checksum)).restoredWorkspace, workspace);
});


test("the shared codec still reads an independently generated Project Tunings v1 archive", t => {
    const { sealed, callSealed, call } = fixture(t);
    const rootKey = randomBytes(32);
    t.after(() => rootKey.fill(0));
    if (process.platform !== "linux") {
        assert.match(callSealed(rootKey, "verify-sealed", sealed).stderr, /^OS_PROJECT_SETTINGS_SEALED_PLATFORM:/);
        return;
    }
    const salt = Buffer.alloc(32, 0x75), nonce = Buffer.alloc(12, 0x17);
    const oldHeader = Buffer.concat([Buffer.from("AgentOS Project Tunings\0v1\0", "ascii"), salt, nonce]);
    const key = Buffer.from(hkdfSync("sha256", rootKey, salt, "agent-os:project-tunings:aes-256-gcm:v1", 32));
    t.after(() => key.fill(0));
    const archive = path.join(path.dirname(sealed), "old-format.agent-os-project-settings.json");
    approved(call("export", source, archive));
    const payload = JSON.parse(fs.readFileSync(archive, "utf8")).payload;
    const cipher = createCipheriv("aes-256-gcm", key, nonce);
    cipher.setAAD(oldHeader);
    fs.writeFileSync(sealed, Buffer.concat([oldHeader, cipher.update(JSON.stringify(payload), "utf8"), cipher.final(), cipher.getAuthTag()]), { mode: 0o600 });
    assert.equal(approved(callSealed(rootKey, "verify-sealed", sealed)).settingCount, 3);
});
