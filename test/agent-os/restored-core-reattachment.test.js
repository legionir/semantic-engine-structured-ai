"use strict";

const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const net = require("node:net");
const { randomBytes, createHash } = require("node:crypto");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { spawn, execFileSync, spawnSync } = require("node:child_process");
const { once } = require("node:events");
const { setTimeout: delay } = require("node:timers/promises");
const { waitFor } = require("../helpers/wait-for");
const repo = process.argv[2] || path.resolve(__dirname, "../..");
const nativePublication = process.argv[3] === "--native-publish";
const { projectCapturedInstallation } = require(path.join(repo, "agent/os/InstallationBackupProjection"));
const { beginInstallationImage } = require(path.join(repo, "agent/os/InstallationRestoreImage"));
const { reconcileInstallationPublication } = require(path.join(repo, "agent/os/InstallationPublicationReview"));
const { projectRootHash } = require(path.join(repo, "agent/projects/ProjectRegistry"));

const host = "127.0.0.1";
const checkTimeout = 8000;
const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");
const json = data => Buffer.from(JSON.stringify(data));
const mkdir = target => { fs.mkdirSync(target, { recursive: true, mode: 0o700 }); return target; };
const globalSettings = { MAX_ITERATIONS: 21, MAX_RUN_MS: 5000 };

async function loopbackPort() {
    const server = net.createServer().listen(0, host);
    await once(server, "listening");
    const port = server.address().port;
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    return port;
}

function childEnv(fixture) {
    return { PATH: "/usr/bin:/bin", HOME: fixture.home, XDG_DATA_HOME: fixture.home, TMPDIR: fixture.top,
        STRUCTURED_AI_ROOT: fixture.system, STRUCTURED_AI_DATA_HOME: fixture.installation, PROJECTS_ROOT: fixture.activation.managedProjectsRoot,
        WORKSPACE_ROOT: fixture.defaultWorkspace, STRUCTURED_AI_TRUST_FILE: path.join(fixture.home, "trust.json"),
        AGENT_ENV_FILE: "none", AGENT_CONSOLE_TOKEN: fixture.token, AGENT_BASE_URL: "http://127.0.0.1:9/v1",
        AGENT_CONSOLE_PASSWORD_REQUIRED: "false", AGENT_APPROVAL: "deny", PROCESS_ORPHAN_SWEEP: "false", AGENT_VERBOSE: "0", RUN_SNAPSHOTS: "false" };
}

async function core(port, fixture, stop, operation) {
    const child = spawn(process.execPath, [path.join(repo, "bin/agent.js"), "--serve", String(port), "--host", host],
        { cwd: fixture.top, env: childEnv(fixture), stdio: ["ignore", "pipe", "pipe"] });
    let pending = "", failed;
    child.stdout.on("data", text => { pending = (pending + text).slice(-4096); });
    child.stderr.resume();
    child.on("error", error => { failed = error; });
    const finished = new Promise(resolve => child.once("close", (code, signal) => resolve({ code, signal })));
    try {
        const base = `http://${host}:${port}`;
        await waitFor(() => {
            if (failed) throw failed;
            assert.equal(child.exitCode, null, "The fixture Core left before readiness.");
            return pending.includes(base);
        }, { label: "fresh Core selects restored data home", timeoutMs: checkTimeout });
        const call = async (resource, { token = fixture.token, body } = {}) => {
            const response = await fetch(base + resource, { signal: AbortSignal.timeout(checkTimeout), method: body ? "POST" : "GET",
                headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { "content-type": "application/json" } : {}) },
                body: body ? JSON.stringify(body) : undefined });
            return { status: response.status, body: await response.json() };
        };
        assert.equal((await call("/api/health")).status, 200);
        await operation(call);
        assert.equal(child.kill(stop), true, "Only the owned fixture process is stopped.");
        const outcome = await Promise.race([finished, delay(checkTimeout, null, { ref: false })]);
        assert.deepEqual(outcome, stop === "SIGKILL" ? { code: null, signal: "SIGKILL" } : { code: 0, signal: null });
    } finally {
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
        await Promise.race([finished, delay(checkTimeout, null, { ref: false })]);
    }
}

function fixture(t) {
    const top = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "restored-core-proof-")));
    t.after(() => fs.rmSync(top, { recursive: true, force: true, maxRetries: 2 }));
    const target = mkdir(path.join(top, "fresh")), stage = mkdir(path.join(top, ".agent-os-installation-staged")), workspaces = mkdir(path.join(target, "workspaces"));
    const targets = ["alpha", "bravo"].map((folder, index) => {
        const root = mkdir(path.join(workspaces, folder));
        const settings = { MAX_ITERATIONS: 30 + index, AGENT_VERBOSE: index === 0 };
        return { root, settings, destinationFolder: folder, destinationProjectId: `prj-${folder}-${projectRootHash(root)}`,
            sourceProjectId: index === 0 ? "prj-old-alpha-00112233" : "prj-old-bravo-33445566" };
    });
    const archive = projectCapturedInstallation(json({ ...globalSettings, AGENT_API_KEY: "excluded-synthetic-marker" }),
        targets.map(({ sourceProjectId, settings }) => ({ sourceProjectId, workspaceProfile: null,
            centralProfile: json({ version: "1", settings: { ...settings, AGENT_API_KEY: "excluded-synthetic-marker" }, permissions: { terminal: true } }) })));
    const image = beginInstallationImage(archive, sha256(archive), target,
        targets.map(({ sourceProjectId, destinationProjectId, destinationFolder }) => ({ sourceProjectId, destinationProjectId, destinationFolder })));
    const files = image.files(), review = image.reconciliationReview();
    const managed = mkdir(path.join(top, "separate-managed-projects"));
    assert.throws(() => image.standaloneActivationReview(workspaces), { code: "OS_INSTALL_RESTORE_STANDALONE_LAYOUT" });
    const activation = image.standaloneActivationReview(managed);
    image.close();
    for (const { name, bytes } of files) {
        const file = path.join(stage, name);
        mkdir(path.dirname(file));
        fs.writeFileSync(file, bytes, { flag: "wx", mode: 0o600 });
    }
    const installation = path.join(target, "installation");
    return { top, target, stage, workspaces, installation, files, review, targets, activation, system: mkdir(path.join(top, "system")),
        home: mkdir(path.join(top, "home")), defaultWorkspace: mkdir(path.join(top, "default")), token: randomBytes(32).toString("hex") };
}

function standbyPublication(f) {
    assert.deepEqual(reconcileInstallationPublication(f.target, f.review), { outcome: "not-present" });
    if (!nativePublication) {
        // Fixture-only analog used by the ordinary local source/extracted test.
        fs.renameSync(f.stage, f.installation);
        return;
    }
    // The operator runner is the separate guest gate. This changes only the
    // synthetic publication boundary in the fixture, never product state.
    const dirFlags = fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW;
    const helper = path.join(f.top, "fixture-publish");
    execFileSync("/usr/bin/cc", ["-std=c11", "-O2", "-Wall", "-Wextra", "-Werror", path.join(repo, "agent/os/native/publish-installation-directory.c"),
        "-o", helper], { cwd: f.top, env: { PATH: "/usr/bin:/bin" }, timeout: checkTimeout });
    const directories = new Set([f.stage]);
    for (const { name } of f.files) {
        const file = path.join(f.stage, name);
        const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
        try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
        for (let dir = path.dirname(file); dir !== f.stage; dir = path.dirname(dir)) directories.add(dir);
    }
    for (const dir of [...directories].sort((a, b) => b.length - a.length)) {
        const fd = fs.openSync(dir, dirFlags);
        try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    }
    const handles = [];
    try {
        for (const dir of [f.top, f.target, f.stage]) handles.push(fs.openSync(dir, dirFlags));
        const step = (cut, status) => {
            const child = spawnSync(process.execPath, [path.join(__dirname, "fixtures", "restore-publication-cut.js"), helper, cut],
                { cwd: f.top, env: {}, stdio: ["ignore", "pipe", "pipe", ...handles], timeout: checkTimeout + 4000 });
            assert.ifError(child.error);
            assert.equal(child.signal, null);
            assert.equal(child.status, status);
            assert.equal(child.stdout.length + child.stderr.length, 0);
        };
        step("before", 31);
        assert.deepEqual(reconcileInstallationPublication(f.target, f.review), { outcome: "not-present" });
        step("after", 32);
        assert.equal(fs.existsSync(f.stage), false);
    } finally { for (const fd of handles) fs.closeSync(fd); }
}

test("the reviewed standalone layout reattaches to existing Core and survives an owned process cut", { skip: process.platform !== "linux", timeout: 40_000 }, async t => {
    const f = fixture(t);
    standbyPublication(f);
    assert.equal(reconcileInstallationPublication(f.target, f.review).outcome, "verified-present");
    const snapshot = async call => {
        const published = await call("/api/agent-os/v1/system");
        assert.equal(published.status, 200);
        const settings = new Map(published.body.settings.map(row => [row.key, row]));
        for (const [key, value] of Object.entries(globalSettings)) assert.deepEqual(settings.get(key), { key, value, source: "override" });
        for (const { sourceProjectId } of f.targets) assert.equal((await call(`/api/projects/${sourceProjectId}/configuration-summary`)).status, 404);
    };
    const attached = async call => {
        for (const row of f.targets) {
            const view = await call(`/api/projects/${row.destinationProjectId}/configuration-summary`);
            assert.equal(view.status, 200);
            assert.equal(view.body.project_id, row.destinationProjectId);
            const settings = new Map(view.body.settings.map(setting => [setting.key, setting]));
            for (const [key, value] of Object.entries(row.settings)) assert.deepEqual(settings.get(key), { key, value, source: "project", layer: "project" });
        }
        const answer = await call("/api/projects");
        assert.deepEqual(answer.body.projects.map(item => item.id).sort(), f.targets.map(item => item.destinationProjectId).sort());
        assert.ok(answer.body.projects.every(item => item.autoStart === false && item.permissions.terminal === false && item.permissions.write === false));
        for (const { name, bytes } of f.files) assert.deepEqual(fs.readFileSync(path.join(f.installation, name)), bytes);
        const registry = fs.readFileSync(path.join(f.installation, "registry.json"), "utf8");
        assert.doesNotMatch(registry, /excluded-synthetic-marker|prj-old/);
    };
    await core(await loopbackPort(), f, "SIGTERM", async call => {
        await snapshot(call);
        assert.equal((await call("/api/projects")).body.projects.length, 0, "No archived projects are attached automatically.");
        for (const row of f.targets) assert.equal((await call(`/api/projects/${row.destinationProjectId}/configuration-summary`)).status, 404);
    });
    // Explicit offline fixture-only registration through the existing local
    // registry, while the initial Core is confirmed stopped. The managed
    // Console path intentionally does not register these standalone roots.
    const registered = JSON.parse(execFileSync(process.execPath, [path.join(__dirname, "fixtures", "restore-register-standalone.js"), repo,
        JSON.stringify(f.activation)], { cwd: f.top, env: childEnv(f), encoding: "utf8", timeout: checkTimeout }));
    assert.deepEqual(registered, f.targets.map(item => item.destinationProjectId));
    await core(await loopbackPort(), f, "SIGKILL", async call => { await snapshot(call); await attached(call); });
    await core(await loopbackPort(), f, "SIGTERM", async call => { await snapshot(call); await attached(call); });
});
