"use strict";

const assert = require("assert/strict");
const path = require("path");
const { bootApp } = require("../../ci/visual/harness");
const admin = "agent-os-desktop-summary-admin-fixture";
const scoped = "agent-os-desktop-summary-scope-fixture";
const first = "prj-summary-first", second = "prj-summary-second";

async function main() {
    process.env.AGENT_CONSOLE_TOKENS = JSON.stringify({ [scoped]: { allowedProjects: [first], permissions: ["project:read"] } });
    const app = await bootApp(admin, { seedDataHome(home) { process.env.PROJECTS_ROOT = path.join(home, "fixture-projects"); } });
    try {
        const get = (id, credential) => fetch(`${app.base}/api/projects/${id}/desktop-summary`, { headers: credential ? { authorization: `Bearer ${credential}` } : {} });
        for (const id of [first, second]) {
            const record = await fetch(`${app.base}/api/projects`, { method: "POST", headers: { authorization: `Bearer ${admin}`, "content-type": "application/json" },
                body: JSON.stringify({ id, name: id, folder: id, createIfMissing: true, autoStart: false }) });
            assert.equal(record.status, 201, await record.text());
        }
        const runtime = require("../../agent/agent");
        runtime.events.emit("approval:request", { project_id: first, agent: "fixture-agent", run_id: "fixture-run", tool: "fixture-tool", arguments: { info: "fixture not displayed" } });
        runtime.events.emit("approval:request", { project_id: second, agent: "other-agent", run_id: "other-run", tool: "fixture-tool" });
        for (let i = 0; i < 25; i++) runtime.events.emit("approval:request", { project_id: second, agent: "busy-other-agent" });
        const last = runtime.events.emit("approval:request", { project_id: first, agent: "latest-agent", arguments: { info: "more fixture text" } });
        runtime.events.emit("approval:request", { project_id: null, agent: "unscoped-agent" });
        assert.equal((await get(first)).status, 401);
        assert.equal((await get(second, scoped)).status, 403);
        assert.equal((await get("prj-missing-summary", admin)).status, 404);
        const result = await get(first, scoped);
        assert.equal(result.status, 200);
        assert.equal(result.headers.get("cache-control"), "no-store");
        const view = await result.json();
        assert.deepEqual(Object.keys(view).sort(), ["active_count", "approval_count", "events", "project_id", "queue_length", "schemaVersion", "status"]);
        assert.equal(view.project_id, first);
        assert.equal(view.status, "idle");
        assert.equal(view.queue_length, 0);
        assert.equal(view.active_count, 0);
        assert.equal(view.approval_count, 0);
        assert.deepEqual(view.events.map(row => row.actor), ["latest-agent", "fixture-agent"]);
        assert.deepEqual(view.events[0], { project_id: first, ordinal: 0, type: "approval:request", at: last.at, actor: "latest-agent", source: "console-project" });
        assert.equal((await (await get(second, admin)).json()).events.length, 20);
        const full = await fetch(`${app.base}/api/projects/${first}/state`, { headers: { authorization: `Bearer ${admin}` } });
        assert.equal(full.status, 200);
        assert.equal((await full.json()).project.id, first);
        console.log("1/1 passed");
    } finally {
        await app.close();
    }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
