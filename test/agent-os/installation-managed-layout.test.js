"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { randomBytes } = require("node:crypto");
const { test } = require("node:test");
const mkdir = target => { fs.mkdirSync(target, { recursive: true, mode: 0o700 }); return target; };
const write = (file, value) => fs.writeFileSync(file, JSON.stringify(value) + "\n", { flag: "wx", mode: 0o600 });

test("managed Console consumes sibling project profiles after explicit fresh registration", { timeout: 10000, skip: process.platform !== "linux" }, async t => {
    const top = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "managed-restore-layout-")));
    // Placement hypothesis only: Core and managed project trees are disjoint
    // siblings inside one synthetic generation. There is no writer, image
    // format, publication, recovery, activation switch or new registry here.
    const generation = path.join(top, "synthetic-generation");
    const data = mkdir(path.join(generation, "core"));
    const managed = mkdir(path.join(generation, "managed"));
    Object.assign(process.env, { AGENT_ENV_FILE: "none", STRUCTURED_AI_ROOT: mkdir(path.join(top, "system")),
        STRUCTURED_AI_DATA_HOME: data, PROJECTS_ROOT: managed, WORKSPACE_ROOT: mkdir(path.join(top, "default")),
        STRUCTURED_AI_TRUST_FILE: path.join(top, "trust.json"), PROJECT_FILE_ENABLED: "1", LOG_FILE_ENABLED: "0",
        AGENT_APPROVAL: "deny", ALLOW_SYSTEM_WORKSPACE: "false", PROCESS_ORPHAN_SWEEP: "false", RUN_SNAPSHOTS: "false",
        AGENT_BASE_URL: "http://127.0.0.1:9/v1", AGENT_CONSOLE_PASSWORD_REQUIRED: "false" });
    let web;
    t.after(async () => {
        try { await web?.close(); }
        finally { fs.rmSync(top, { recursive: true, force: true }); }
    });
    const globalFile = path.join(data, "settings-overrides.json");
    const registry = path.join(data, "registry.json");
    write(globalFile, { MAX_ITERATIONS: 21 });
    const { projectRootHash } = require("../../agent/projects/ProjectRegistry");
    const { assertSeparate } = require("../../agent/projects/SystemOverlap");
    assert.throws(() => assertSeparate(generation), { code: "SYSTEM_FOLDER" });
    const targets = ["alpha", "beta"].map((folder, index) => {
        const project = path.join(managed, folder);
        const files = mkdir(path.join(project, "files"));
        const id = `prj-${folder}-${projectRootHash(files)}`;
        const profile = path.join(mkdir(path.join(project, "agent")), "project.json");
        const wrong = path.join(mkdir(path.join(data, "projects", id)), "project.json");
        const value = 31 + index;
        write(profile, { version: "1", settings: { MAX_ITERATIONS: value } });
        // A value in the usual standalone location must never be emitted in
        // place of the exact managed profile, even for the correct new ID.
        write(wrong, { version: "1", settings: { MAX_ITERATIONS: 91 + index } });
        assert.doesNotThrow(() => assertSeparate(files));
        return { folder, files, id, profile, wrong, value };
    });
    const stamped = [globalFile, ...targets.flatMap(row => [row.profile, row.wrong])].map(file => [file, fs.readFileSync(file)]);
    const runtime = require("../../agent/agent");
    const { createServer } = require("../../web/server");
    assert.equal(runtime.settings.get("AGENT_APPROVAL"), "deny");
    const admin = randomBytes(32).toString("hex");
    web = createServer(runtime, { token: admin });
    const address = await web.listen(0, "127.0.0.1");
    const request = async (url, body, token = admin) => {
        const response = await fetch(`http://127.0.0.1:${address.port}${url}`, { method: body ? "POST" : "GET", signal: AbortSignal.timeout(2500),
            headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { "content-type": "application/json" } : {}) },
            body: body ? JSON.stringify(body) : undefined });
        return { status: response.status, json: await response.json() };
    };
    const summary = id => request(`/api/projects/${id}/configuration-summary`);
    assert.deepEqual((await request("/api/projects")).json.projects, []);
    assert.equal(fs.existsSync(registry), false);
    for (const { id } of targets) assert.equal((await summary(id)).status, 404);
    const permissions = { read: false, write: false, terminal: false, git: false };
    const registration = folder => ({ folder, createIfMissing: false, autoStart: false, permissions });
    assert.equal((await request("/api/projects", registration("alpha"), null)).status, 401);
    assert.equal(fs.existsSync(registry), false);
    assert.equal((await request("/api/projects", registration("not-staged"))).status, 400);
    assert.equal(fs.existsSync(path.join(managed, "not-staged")), false);
    for (const { folder, id, files, profile, value } of targets) {
        const added = await request("/api/projects", registration(folder));
        assert.equal(added.status, 201);
        const record = added.json.project;
        assert.equal(record.id, id);
        assert.equal(record.rootPath, files);
        assert.equal(record.autoStart, false);
        assert.deepEqual(record.permissions, permissions);
        assert.equal(path.join(runtime.projects.createProjectContext(record).dataRoot, "project.json"), profile);
        const view = await summary(id);
        assert.equal(view.status, 200);
        assert.deepEqual(view.json.settings.find(setting => setting.key === "MAX_ITERATIONS"),
            { key: "MAX_ITERATIONS", value, source: "project", layer: "project" });
        assert.deepEqual(fs.readdirSync(files), []);
    }
    const settings = await request("/api/agent-os/v1/system");
    assert.equal(settings.status, 200);
    assert.deepEqual(settings.json.settings.find(setting => setting.key === "MAX_ITERATIONS"), { key: "MAX_ITERATIONS", value: 21, source: "override" });
    const current = JSON.parse(fs.readFileSync(registry, "utf8")).projects;
    assert.deepEqual(Object.keys(current).sort(), targets.map(row => row.id).sort());
    assert.ok(Object.values(current).every(row => row.autoStart === false && Object.values(row.permissions).every(value => value === false)));
    for (const [file, before] of stamped) assert.deepEqual(fs.readFileSync(file), before);
});
