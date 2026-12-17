"use strict";

const assert = require("assert/strict");
const path = require("path");
const fs = require("fs");
const { bootApp } = require("../../ci/visual/harness");
const admin = "agent-os-desktop-summary-admin-fixture";
const scoped = "agent-os-desktop-summary-scope-fixture";
const first = "prj-summary-first", second = "prj-summary-second";

async function main() {
    process.env.AGENT_CONSOLE_TOKENS = JSON.stringify({ [scoped]: { allowedProjects: [first], permissions: ["project:read"] } });
    const app = await bootApp(admin, { seedDataHome(home) { process.env.PROJECTS_ROOT = path.join(home, "fixture-projects"); } });
    try {
        const get = (id, credential, view = "desktop-summary") => fetch(`${app.base}/api/projects/${id}/${view}`, { headers: credential ? { authorization: `Bearer ${credential}` } : {} });
        const records = new Map();
        for (const id of [first, second]) {
            const record = await fetch(`${app.base}/api/projects`, { method: "POST", headers: { authorization: `Bearer ${admin}`, "content-type": "application/json" },
                body: JSON.stringify({ id, name: id, folder: id, createIfMissing: true, autoStart: false }) });
            assert.equal(record.status, 201);
            const { project } = await record.json();
            records.set(id, project);
            const agents = path.join(project.rootPath, ".agent", "agents");
            const name = id === first ? "only-first-agent" : "only-second-agent";
            fs.mkdirSync(agents, { recursive: true });
            fs.writeFileSync(path.join(agents, `${name}.md`), `---\nname: ${name}\ndescription: Private fixture description\ntools: []\n---\nPrivate fixture instructions.\n`);
        }
        const runtime = require("../../agent/agent");
        runtime.events.emit("approval:request", { project_id: first, agent: "fixture-agent", run_id: "fixture-run", tool: "fixture-tool", arguments: { info: "fixture not displayed" } });
        runtime.events.emit("approval:request", { project_id: second, agent: "other-agent", run_id: "other-run", tool: "fixture-tool" });
        for (let i = 0; i < 25; i++) runtime.events.emit("approval:request", { project_id: second, agent: "busy-other-agent" });
        const last = runtime.events.emit("approval:request", { project_id: first, agent: "latest-agent", arguments: { info: "more fixture text" } });
        runtime.events.emit("approval:request", { project_id: null, agent: "unscoped-agent" });
        for (const view of ["desktop-summary", "agents"]) {
            for (const [id, credential, status] of [[first, undefined, 401], [second, scoped, 403], ["prj-missing-summary", admin, 404]]) {
                const response = await get(id, credential, view);
                assert.equal(response.status, status);
                const denial = await response.json();
                assert.equal(typeof denial.error, "string");
                assert.equal(Object.hasOwn(denial, "agents"), false);
                assert.equal(Object.hasOwn(denial, "events"), false);
            }
        }
        const ownAgents = await get(first, scoped, "agents");
        assert.equal(ownAgents.status, 200);
        assert.equal(ownAgents.headers.get("cache-control"), "no-store");
        const directory = { schemaVersion: 1, project_id: first, agents: [{ name: "only-first-agent" }] };
        assert.deepEqual(await ownAgents.json(), directory);
        assert.deepEqual(await (await get(first, scoped, "agents")).json(), directory);
        assert.deepEqual(await (await get(second, admin, "agents")).json(), {
            schemaVersion: 1, project_id: second, agents: [{ name: "only-second-agent" }]
        });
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
        const root = runtime.projects.createProjectContext(records.get(first)).dataRoot;
        const ours = { project_id: first, type: "approval:resolved", id: "fixture-decision-a", at: Date.now() - 10000,
            approved: false, tool: "private-fixture-tool", arguments: { notes: "never projected" } };
        const sibling = { ...ours, project_id: second, id: "fixture-decision-b", approved: true };
        await runtime.eventstore.appendToRoot(ours, root);
        await runtime.eventstore.appendToRoot(sibling, root);
        // A live event already visible in memory can also be on disk.
        await runtime.eventstore.appendToRoot(last, root);
        const durable = await (await get(first, scoped)).json();
        const outcomes = durable.events.filter(row => row.type === "approval:resolved");
        assert.deepEqual(outcomes, [{ project_id: first, ordinal: 2, type: "approval:resolved", at: ours.at,
            actor: null, source: "console-project", decision: "denied" }]);
        assert.doesNotMatch(JSON.stringify(durable), /private-fixture-tool|never projected|fixture-decision-|prj-summary-second/);
        assert.equal(durable.events.filter(row => row.actor === "latest-agent").length, 1);
        const tailDir = path.join(root, "tail-fixture");
        fs.mkdirSync(tailDir);
        const { recentProjectEvents } = require("../../agent/persistence/EventStoreTail");
        const day = Date.UTC(2026, 7, 14, 16);
        const file = path.join(tailDir, "2026-08-14.jsonl");
        fs.writeFileSync(file, '{"id":"outside-byte-window"}\n' + "x".repeat(65550) + '\n{"id":"in-tail"}\n{"broken":');
        fs.writeFileSync(path.join(tailDir, "2026-08-13.jsonl"), '{"id":"previous-day"}\n');
        fs.writeFileSync(path.join(tailDir, "2026-08-11.jsonl"), '{"id":"outside-day-window"}\n');
        assert.deepEqual(recentProjectEvents(tailDir, day).map(row => row.id), ["in-tail", "previous-day"]);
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
