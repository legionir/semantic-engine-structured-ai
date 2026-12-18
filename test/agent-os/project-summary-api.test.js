"use strict";

const assert = require("assert/strict");
const path = require("path");
const fs = require("fs");
const { bootApp } = require("../../ci/visual/harness");
const queue = require("../../agent/os/TaskStore");
const { execFileSync, spawn } = require("node:child_process");
const { once } = require("node:events");
const readline = require("node:readline");
const { waitFor } = require("../helpers/wait-for");
const cli = path.resolve(__dirname, "../../bin/agent-os-catalog.js");
const example = require("../../docs/agent-os/example-card.json");
const admin = "agent-os-desktop-summary-admin-fixture";
const scoped = "agent-os-desktop-summary-scope-fixture";
const first = "prj-summary-first", second = "prj-summary-second";

const workerView = "desktop-summary?view=manifest-validation";

async function daemonOutcome(store, taskId) {
    const child = spawn(process.execPath, [cli, store, "worker"], { env: { ...process.env, AGENT_ENV_FILE: "none" }, stdio: ["ignore", "pipe", "pipe"] });
    const exited = once(child, "exit");
    const stdout = readline.createInterface({ input: child.stdout });
    const rows = [];
    stdout.on("line", line => { if (line.startsWith('{') && line.endsWith('}')) rows.push(JSON.parse(line)); });
    let stderr = "";
    child.stderr.on("data", chunk => { stderr += chunk.toString(); });
    try {
        await waitFor(() => {
            assert.equal(child.exitCode, null, stderr);
            return rows.some(row => row.taskId === taskId);
        }, { label: "standalone daemon reports the exact retried task", timeoutMs: 8000, intervalMs: 40 });
        return rows.find(row => row.taskId === taskId);
    } finally {
        stdout.close();
        if (child.exitCode === null && child.signalCode === null) child.kill(process.platform === "win32" ? "SIGKILL" : "SIGTERM");
        await exited;
    }
}

async function checkWorkerView(get, store) {
    const call = (credential = admin, id = first, view = workerView) => get(id, credential, view);
    assert.equal((await get(first, null, workerView)).status, 401);
    assert.equal((await call(scoped)).status, 403);
    assert.equal((await call(scoped, second)).status, 403);
    assert.equal((await call(admin, "prj-no-such-worker-project")).status, 404);
    const invalid = await call(admin, first, workerView + "&view=manifest-validation");
    assert.equal(invalid.status, 400);
    assert.equal((await invalid.json()).code, "OS_PROJECT_VALIDATION_QUERY");
    assert.equal((await call(admin, first, workerView + "&root=fixture")).status, 400);
    const off = await call();
    assert.equal(off.status, 404);
    assert.equal((await off.json()).code, "OS_PROJECT_VALIDATION_DISABLED");

    process.env.AGENT_OS_DECLARATIVE_CATALOG = store;
    const blank = { schemaVersion: 1, project_id: first, kind: "manifest-validation", tasks: [], truncated: false };
    assert.deepEqual(await (await call()).json(), blank);
    const manifest = (id, projectId) => ({ ...example, id, scope: { kind: "project", id: projectId },
        view: { kind: "text-card", body: "worker-body-private-fixture" } });
    const started = Date.now() - 5000;
    const sibling = queue.enqueue(store, manifest("fixture.related-worker", second), { at: started, readyAt: started + 60_000 });
    const own = queue.enqueue(store, manifest("fixture.related-worker", first), { at: started, requestId: "private-trace-submission" });
    const interrupted = queue.claim(store, { at: started + 1, leaseMs: 50, worker: "worker-synthetic-interrupted" });
    assert.equal(interrupted.id, own);
    const stdout = await daemonOutcome(store, own);
    assert.deepEqual(stdout, { taskId: own, accepted: true, attemptId: stdout.attemptId, outcome: "completed", taskStatus: "completed" });
    const traceBytes = execFileSync(process.execPath, [cli, store, "trace", own], { encoding: "utf8", timeout: 8000 });
    const trace = JSON.parse(traceBytes);
    assert.equal(trace.schemaVersion, 1);
    assert.equal(trace.kind, "manifest-validation-attempt-trace");
    assert.deepEqual(trace.scope, { kind: "project", id: first });
    assert.equal(trace.taskId, stdout.taskId);
    assert.equal(trace.status, stdout.taskStatus);
    assert.equal(trace.priorAttemptCount, 0);
    assert.equal(trace.attempts.length, 2);
    assert.deepEqual(trace.attempts[0], { attemptId: interrupted.attempts[0].id, number: 1, worker: "worker-synthetic-interrupted",
        startedAt: started + 1, endedAt: trace.attempts[0].endedAt, outcome: "interrupted", checkpointRecorded: false });
    assert.ok(trace.attempts[0].endedAt > interrupted.lease.until);
    assert.equal(trace.attempts[1].attemptId, stdout.attemptId);
    assert.equal(trace.attempts[1].number, 2);
    assert.equal(trace.attempts[1].outcome, stdout.outcome);
    assert.equal(trace.attempts[1].checkpointRecorded, true);
    for (const hidden of [interrupted.lease.token, "private-trace-submission", "worker-body-private-fixture", sibling, store, "digest"]) {
        assert.ok(!traceBytes.includes(hidden), hidden);
    }
    const held = queue.enqueue(store, manifest("fixture.denied-worker", first), { holdForReview: true, requestId: "worker-private-request" });
    const decided = Date.now();
    assert.equal(queue.reviewTask(store, held, false, decided), true);
    const approved = queue.enqueue(store, manifest("fixture.approved-worker", first), { holdForReview: true });
    const approvedAt = Date.now();
    assert.equal(queue.reviewTask(store, approved, true, approvedAt), true);
    const system = queue.enqueue(store, { ...example, id: "fixture.system-worker" }, { holdForReview: true });
    const user = queue.enqueue(store, { ...example, id: "fixture.user-worker", scope: { kind: "user", id: first } }, { holdForReview: true });
    for (let i = 0; i < 10; i++) queue.enqueue(store, manifest(`fixture.older-${i}`, first), { holdForReview: true, at: started + i });

    const file = path.join(store, "tasks.json");
    const before = fs.readFileSync(file);
    const response = await call();
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const text = await response.text();
    const projection = JSON.parse(text);
    assert.deepEqual(Object.keys(projection).sort(), Object.keys(blank).sort());
    assert.equal(projection.project_id, first);
    assert.equal(projection.kind, "manifest-validation");
    assert.equal(projection.truncated, true);
    assert.equal(projection.tasks.length, 10);
    assert.ok(projection.tasks.every((item, i) => i === 0 || item.updated_at <= projection.tasks[i - 1].updated_at));
    const completed = projection.tasks.find(row => row.task_id === own);
    assert.deepEqual(completed, { task_id: own, package_id: "fixture.related-worker", status: "completed",
        updated_at: completed.updated_at, checkpoint_recorded: true, last_attempt_id: stdout.attemptId, review: null });
    assert.deepEqual(projection.tasks.find(row => row.task_id === held).review, { decision: "refused", at: decided });
    assert.deepEqual(projection.tasks.find(row => row.task_id === approved).review, { decision: "approved", at: approvedAt });
    for (const secret of [sibling, system, user, second, store, "worker-body-private-fixture", "worker-private-request", "private-trace-submission", interrupted.attempts[0].id, "worker-synthetic-interrupted", "digest", "lease", "local-operator"]) {
        assert.ok(!text.includes(secret), `unprojected fixture: ${secret}`);
    }
    const other = await (await call(admin, second)).json();
    assert.equal(other.project_id, second);
    assert.deepEqual(other.tasks.map(row => row.task_id), [sibling]);
    assert.equal(other.tasks[0].last_attempt_id, null);
    assert.ok(!JSON.stringify(other).includes(stdout.attemptId));
    const global = await fetch(new URL("/api/agent-os/v1/validation-status", response.url), { headers: { authorization: `Bearer ${admin}` } });
    assert.equal(global.status, 200);
    assert.deepEqual((await global.json()).tasks.map(row => row.id), [system]);
    assert.deepEqual(fs.readFileSync(file), before, "reads leave the saved queue byte-identical");

    fs.writeFileSync(file, "{broken fixture");
    try {
        const down = await call();
        assert.equal(down.status, 503);
        assert.deepEqual(await down.json(), { schemaVersion: 1, code: "OS_PROJECT_VALIDATION_UNAVAILABLE", error: "Project manifest validation could not be opened." });
        const regular = await get(first, scoped);
        assert.equal(regular.status, 200, "ordinary project activity is not affected by a broken Worker store");
        assert.equal((await regular.json()).project_id, first);
    } finally { fs.writeFileSync(file, before); }
    assert.deepEqual(await (await call()).json(), projection);
}

async function main() {
    process.env.AGENT_CONSOLE_TOKENS = JSON.stringify({ [scoped]: { allowedProjects: [first], permissions: ["project:read"] } });
    delete process.env.AGENT_OS_DECLARATIVE_CATALOG;
    let workerStore;
    const app = await bootApp(admin, { seedDataHome(home) {
        process.env.PROJECTS_ROOT = path.join(home, "fixture-projects");
        workerStore = path.join(home, "private-worker-fixture");
        fs.mkdirSync(workerStore, { mode: 0o700 });
    } });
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
        await checkWorkerView(get, workerStore);
        console.log("1/1 project Activity, Agents and exact-project Worker views passed");
    } finally {
        await app.close();
    }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
