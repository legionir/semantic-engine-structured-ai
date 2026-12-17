"use strict";

const assert = require("assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { bootApp } = require("../../ci/visual/harness");
const token = "project-memory-admin-test-fixture";
const scoped = "project-memory-scoped-test-fixture";

async function main() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agent-os-memory-"));
    process.env.STRUCTURED_AI_ROOT = path.join(root, "system");
    process.env.PROJECTS_ROOT = path.join(root, "projects");
    process.env.AGENT_CONSOLE_TOKENS = JSON.stringify({ [scoped]: { allowedProjects: ["prj-memory"], permissions: ["project:read"] } });
    let app;
    try {
        app = await bootApp(token);
        const registered = await fetch(`${app.base}/api/projects`, {
            method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
            body: JSON.stringify({ id: "prj-memory", name: "Memory fixture", folder: "sample", createIfMissing: true, autoStart: false })
        });
        assert.equal(registered.status, 201);
        const { project } = await registered.json();
        const { dataRoot } = require("../../agent/projects/ProjectContext").createProjectContext(project);
        const relative = path.relative(root, dataRoot);
        assert.ok(relative && !relative.startsWith("..") && !path.isAbsolute(relative));
        const get = (credential, id = "prj-memory") => fetch(`${app.base}/api/projects/${id}/memory-summary`, {
            headers: credential ? { authorization: `Bearer ${credential}` } : {}
        });
        assert.equal((await get()).status, 401);
        assert.equal((await get(scoped)).status, 403);
        assert.equal((await get(token, "prj-nonexistent")).status, 404);
        const empty = await (await get(token)).json();
        assert.equal(empty.present, false);
        fs.mkdirSync(dataRoot, { recursive: true });
        const file = path.join(dataRoot, "memory.json");
        fs.writeFileSync(file, JSON.stringify({ version: 1, updated_at: "2026-10-01T00:00:00Z", facts: ["private fixture one", "private fixture two"], goals: ["private goal"] }));
        const response = await get(token);
        assert.equal(response.status, 200);
        assert.equal(response.headers.get("cache-control"), "no-store");
        const data = await response.json();
        assert.deepEqual(data, { schemaVersion: 1, project_id: "prj-memory", present: true, updatedAt: "2026-10-01T00:00:00.000Z",
            counts: { goals: 1, decisions: 0, files: 0, requirements: 0, constraints: 0, facts: 2, open_tasks: 0, done: 0 } });
        assert.equal(JSON.stringify(data).includes("private"), false);
        fs.writeFileSync(file, Buffer.alloc(1024 * 1024 + 1));
        const failed = await get(token);
        assert.equal(failed.status, 503);
        assert.deepEqual(await failed.json(), { schemaVersion: 1, code: "OS_MEMORY_UNAVAILABLE", error: "The project memory summary is unavailable." });
        console.log("1/1 passed");
    } finally {
        if (app) await app.close();
        fs.rmSync(root, { recursive: true, force: true });
    }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
