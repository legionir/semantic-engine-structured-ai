"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const Ajv = require("ajv");
const { routes } = require("../../agent/os/HttpContract");
const { bootApp } = require("../../ci/visual/harness");
const distribution = process.argv[2] ? fs.realpathSync(process.argv[2]) : path.resolve(__dirname, "../..");
const queue = require(path.join(distribution, "agent/os/TaskStore"));
const { workOnce } = require(path.join(distribution, "agent/os/TaskRunner"));
const { activeAttempt, digestManifest } = require(path.join(distribution, "agent/os/TaskHistory"));
const example = require("../../docs/agent-os/example-card.json");

const admin = "validation-submit-admin-fixture-only";
const scoped = "validation-submit-project-fixture-only";
const a = "prj-admission-alpha", b = "prj-admission-beta";
const flag = "AGENT_OS_ENABLE_PROJECT_VALIDATION_SUBMIT";
const rootSetting = "AGENT_OS_DECLARATIVE_CATALOG";
const key = "synthetic-request-key01";
const check = new Ajv({ strict: true, ownProperties: true });
const submitBody = project => ({ request_key: key, manifest: { ...example, scope: { kind: "project", id: project } } });

test("single-host static validation admission uses only the opt-in exact-project path", { skip: process.platform !== "linux", timeout: 20_000 }, async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agent-os-project-validation-"));
    const prior = Object.fromEntries([rootSetting, flag, "AGENT_CONSOLE_TOKENS"].map(name => [name, process.env[name]]));
    delete process.env[flag];
    process.env[rootSetting] = root;
    process.env.AGENT_CONSOLE_TOKENS = JSON.stringify({ [scoped]: { allowedProjects: [a], permissions: ["project:read", "project:write"] } });
    let app;
    try {
        app = await bootApp(admin, { distribution });
        async function request(url, options = {}) {
            const { token = admin, raw, body, contentType = "application/json", method = "GET", headers = {} } = options;
            const response = await fetch(`${app.base}${url}`, { method,
                headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(method === "POST" ? { "content-type": contentType } : {}), ...headers },
                body: raw ?? (body === undefined ? undefined : JSON.stringify(body)) });
            return { status: response.status, cache: response.headers.get("cache-control"), value: await response.json() };
        }
        const endpoint = project => `/api/projects/${project}/manifest-validation`;
        const submit = (project, body = submitBody(project), extra = {}) => request(endpoint(project), { method: "POST", body, ...extra });
        const lookup = (project, id, options) => request(`${endpoint(project)}/${id}`, options);
        const create = id => request("/api/projects", { method: "POST", body: { id, name: id, folder: id, createIfMissing: true, autoStart: false } });
        for (const project of [a, b]) assert.equal((await create(project)).status, 201);
        assert.equal((await submit(a)).status, 404, "default off even with the existing catalog root");
        process.env[flag] = "1";
        assert.equal((await submit(a, undefined, { token: null })).status, 401);
        assert.equal((await submit(a, undefined, { token: scoped })).status, 403);
        assert.equal((await submit("prj-admission-absent")).status, 404);
        assert.equal((await submit(a, submitBody(b))).status, 400);
        assert.equal((await submit(a, { ...submitBody(a), request_key: key + "\n" })).status, 400);
        assert.equal((await submit(a, { ...submitBody(a), root: "not-an-option" })).status, 400);
        assert.equal((await submit(a, { ...submitBody(a), readyAt: Date.now() + 1000 })).status, 400);
        assert.equal((await submit(a, undefined, { contentType: "text/plain" })).status, 415);
        assert.equal((await submit(a, undefined, { raw: "x".repeat(16 * 1024 + 1) })).status, 413);
        assert.equal((await submit(a, { ...submitBody(a), manifest: { ...submitBody(a).manifest, capabilities: ["sample.request"] } })).status, 400);
        fs.chmodSync(root, 0o750);
        assert.equal((await submit(a)).status, 503);
        fs.chmodSync(root, 0o700);
        assert.deepEqual(queue.read(root).tasks, [], "all refused requests leave the store empty");

        const first = await submit(a);
        assert.equal(first.status, 202);
        assert.equal(first.cache, "no-store");
        assert.equal(first.value.project_id, a);
        assert.match(first.value.correlation_id, /^pval1\.[a-f0-9]{64}$/);
        assert.equal(check.validate(routes.submitProjectValidation.success, first.value), true, check.errorsText());
        assert.deepEqual(Object.keys(first.value).sort(), ["correlation_id", "project_id", "schemaVersion", "task_id"]);
        const queued = queue.read(root).tasks[0];
        assert.equal(queued.id, first.value.task_id);
        assert.equal(queued.status, "queued", "API returns before a worker claims the persisted task");
        const reversed = Object.fromEntries(Object.entries(submitBody(a).manifest).reverse());
        assert.deepEqual((await submit(a, { request_key: key, manifest: reversed })).value, first.value);
        const changed = { ...submitBody(a), manifest: { ...submitBody(a).manifest, name: "Different synthetic text" } };
        assert.equal((await submit(a, changed)).status, 409);
        assert.equal(queue.read(root).tasks.length, 1);

        const at = Date.now();
        const leaseMs = 10_000;
        const held = queue.claim(root, { at, leaseMs, worker: "fixture-held" });
        assert.equal(held.id, queued.id);
        const second = await submit(b);
        assert.equal(second.status, 202, "another project can submit while the first attempt is held");
        assert.notEqual(second.value.task_id, first.value.task_id);
        assert.notEqual(second.value.correlation_id, first.value.correlation_id);
        assert.equal((await lookup(b, queued.id)).status, 404);
        assert.equal((await lookup(a, queued.id, { token: scoped })).status, 403);
        assert.equal((await lookup(a, queued.id)).value.status, "running");
        assert.deepEqual(await workOnce(root), { taskId: second.value.task_id, accepted: true });
        const checked = await lookup(b, second.value.task_id);
        assert.equal(checked.value.status, "completed");
        assert.equal(checked.value.checkpoint_recorded, true);
        assert.equal(checked.value.correlation_id, second.value.correlation_id);
        assert.equal(check.validate(routes.projectValidationTask.success, checked.value), true, check.errorsText());
        assert.deepEqual(Object.keys(checked.value).sort(), ["checkpoint_recorded", "correlation_id", "last_attempt_id", "project_id", "schemaVersion", "status", "task_id"]);

        // Simulate a controller leaving exact durable proof before completion.
        const attemptId = activeAttempt(held).id;
        assert.equal(queue.checkpoint(root, held.id, held.lease.token, { attemptId, digest: digestManifest(held.manifest) }, at + 1), true);
        assert.equal(queue.claim(root, { at: at + leaseMs, worker: "fixture-replacement" }), null);
        assert.equal(queue.finish(root, held.id, held.lease.token, true, at + leaseMs + 1), false);
        assert.deepEqual((await lookup(a, queued.id)).value, { ...first.value, status: "completed", last_attempt_id: attemptId, checkpoint_recorded: true });
        assert.equal(queue.read(root).tasks.find(row => row.id === queued.id).attempts.length, 1);
        assert.deepEqual(fs.readdirSync(root), ["tasks.json"], "validation never installs content or writes project data");
        const widget = { ...submitBody(b).manifest, type: "widget", id: "fixture.portable-widget",
            runtime: { kind: "declarative", entry: "text-widget" },
            view: { kind: "text-widget", body: "Synthetic widget", sourceId: "portable", section: "Fixture", order: 1 } };
        assert.equal((await submit(b, { request_key: key + "widget", manifest: { ...widget, view: { ...widget.view, sourceId: "external" } } })).status, 400);
        const widgetTask = await submit(b, { request_key: key + "widget", manifest: widget });
        assert.equal(widgetTask.status, 202);
        assert.equal(queue.control(root, widgetTask.value.task_id, "pause"), true);
        const paused = await lookup(b, widgetTask.value.task_id);
        assert.equal(paused.value.status, "paused");
        assert.equal(check.validate(routes.projectValidationTask.success, paused.value), true, check.errorsText());
        assert.equal(Object.hasOwn(paused.value, "controlAudit"), false);
        assert.equal(queue.control(root, widgetTask.value.task_id, "resume"), true);
        assert.deepEqual(await workOnce(root), { taskId: widgetTask.value.task_id, accepted: true });
        assert.equal((await lookup(b, widgetTask.value.task_id)).value.status, "completed");
        const legacy = await request(`/api/projects/${a}/desktop-summary?view=manifest-validation`);
        assert.deepEqual(legacy.value.tasks.map(row => row.task_id), [queued.id]);
    } finally {
        try { await app?.close(); } finally {
            for (const [name, value] of Object.entries(prior)) {
                if (value === undefined) delete process.env[name];
                else process.env[name] = value;
            }
            fs.rmSync(root, { recursive: true, force: true });
        }
    }
});

test("trusted Core links an existing exact Run to the pure Worker and cold local trace", { timeout: 15_000 }, async () => {
    const { execFileSync } = require("node:child_process");
    const { RunManager, runManager } = require(path.join(distribution, "agent/runtime/RunManager"));
    const { restrict } = require(path.join(distribution, "agent/runtime/RunProjectAccess"));
    const { createProjectContext } = require(path.join(distribution, "agent/projects/ProjectContext"));
    const { load, save } = require(path.join(distribution, "agent/projects/ProjectStore"));
    const { admitFromCurrentRun, status } = require(path.join(distribution, "agent/os/ProjectValidationAdmission"));
    const { report } = require(path.join(distribution, "agent/os/TaskReport"));
    const { names } = require(path.join(distribution, "agent/os/ValidationEvents"));
    const { deliverCommitted } = require(path.join(distribution, "agent/os/ValidationEventDelivery"));
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agent-os-linked-validation-"));
    try {
        const store = path.join(root, "catalog");
        const registry = path.join(root, "projects.json");
        const records = Object.fromEntries([a, b].map(id => {
            const rootPath = path.join(root, id);
            fs.mkdirSync(rootPath);
            return [id, { id, name: id, rootPath, dataRoot: path.join(rootPath, "private-data") }];
        }));
        save({ projects: records }, registry);
        const project = id => createProjectContext(load(registry).projects[id]);
        const makeRun = (id, options) => runManager.createRun({ project: project(id), projectAccess: restrict(id),
            task: "fixture private Run input", ...options });
        const runA = makeRun(a), runB = makeRun(b);
        assert.throws(() => admitFromCurrentRun(store, a, submitBody(a)), { code: "OS_PROJECT_VALIDATION_RUN_SCOPE" });
        await runManager.execute(makeRun(a, { planMode: true }), () => {
            assert.throws(() => admitFromCurrentRun(store, a, submitBody(a)), { code: "OS_PROJECT_VALIDATION_RUN_SCOPE" });
        });
        await runManager.execute(makeRun(a), current => {
            current.cancellation.abort();
            assert.throws(() => admitFromCurrentRun(store, a, submitBody(a)), { code: "OS_PROJECT_VALIDATION_RUN_SCOPE" });
        });
        const otherManager = new RunManager();
        const foreign = otherManager.createRun({ project: project(a) });
        await runManager.execute(foreign, () => {
            assert.throws(() => admitFromCurrentRun(store, a, submitBody(a)), { code: "OS_PROJECT_VALIDATION_RUN_SCOPE" });
        });

        // Representative prior-format task in the same catalog; it remains unlinked.
        const existing = queue.enqueue(store, submitBody(a).manifest, { readyAt: Date.now() + 60_000, requestId: "prior-local-request" });
        const oldRow = queue.read(store).tasks.find(row => row.id === existing);
        let first, second, firstAttempt;
        await runManager.execute(runA, async current => {
            assert.throws(() => admitFromCurrentRun(store, b, submitBody(b)), { code: "OS_PROJECT_VALIDATION_RUN_SCOPE" });
            assert.throws(() => admitFromCurrentRun(store, a, { ...submitBody(a), run_id: runB.runId }), { code: "OS_PROJECT_VALIDATION_INPUT" });
            first = admitFromCurrentRun(store, a, submitBody(a));
            assert.equal(first.run_id, current.runId);
            assert.match(first.correlation_id, /^pvalrun1\.[a-f0-9]{64}$/);
            assert.deepEqual(admitFromCurrentRun(store, a, submitBody(a)), first);
            assert.throws(() => admitFromCurrentRun(store, a, { ...submitBody(a), manifest: { ...submitBody(a).manifest, name: "Different text" } }),
                { code: "OS_TASK_REQUEST_CONFLICT" });
            const row = queue.read(store).tasks.find(task => task.id === first.task_id);
            assert.equal(row.status, "queued", "receipt precedes Worker execution");
            assert.equal(row.runId, current.runId);
            assert.equal(row.requestId, first.correlation_id);
            const [admitted] = row.validationEvents;
            assert.deepEqual(admitted, { schemaVersion: 1, id: admitted.id, name: names.admission, at: row.createdAt, projectId: a,
                runId: first.run_id, correlationId: first.correlation_id, taskId: first.task_id, attemptId: null });
            assert.match(admitted.id, /^valevt1\.[a-f0-9]{64}$/);
            assert.equal(row.validationEvents.length, 1);
            assert.equal(await status(store, a, row.id), null, "existing HTTP receipt lookup does not expose a linked admission");
            const since = Date.now();
            const held = queue.claim(store, { at: since, worker: "fixture-held", leaseMs: 10_000 });
            assert.equal(held.id, row.id);
            firstAttempt = activeAttempt(held).id;
            const active = report(store, row.id);
            assert.equal(active.phase, "validating");
            assert.equal(active.attempt.id, firstAttempt);
            assert.equal(active.evidence, null);
            assert.deepEqual(active.changedFiles, []);
            assert.equal(active.nextWake.reason, "lease-expiry");
            assert.throws(() => queue.finish(store, row.id, held.lease.token, true, since + 1), { code: "OS_TASK_EVIDENCE_MISSING" });
            // Admission in a real sibling Run does not wait for the first claim.
            await runManager.execute(runB, () => { second = admitFromCurrentRun(store, b, submitBody(b)); });
            assert.equal(second.run_id, runB.runId);
            assert.notEqual(second.correlation_id, first.correlation_id);
            assert.equal(queue.read(store).tasks.find(task => task.id === row.id).status, "running");
            const outcome = await workOnce(store, { includeOutcome: true });
            assert.deepEqual(outcome, { taskId: second.task_id, accepted: true, attemptId: outcome.attemptId, outcome: "completed",
                taskStatus: "completed", projectId: b, runId: runB.runId, correlationId: second.correlation_id });
            assert.match(outcome.attemptId, /^attempt-/);
            assert.equal(queue.checkpoint(store, row.id, held.lease.token, { attemptId: firstAttempt, digest: digestManifest(held.manifest) }, since + 1), true);
            const proved = report(store, row.id);
            assert.equal(proved.status, "running");
            assert.equal(proved.phase, "proof-recorded");
            assert.deepEqual(proved.remaining, ["finalize-task"]);
            assert.equal(proved.evidence.binding, "task-and-attempt-v1");
            const beforeFinalization = queue.read(store).tasks.find(task => task.id === row.id).validationEvents;
            assert.deepEqual(beforeFinalization.map(event => [event.name, event.attemptId]), [[names.admission, null], [names.proof, firstAttempt]]);
            assert.equal(beforeFinalization[0].id, admitted.id);
            const replacement = execFileSync(process.execPath, ["-e", `
                const [modulePath, root, at] = process.argv.slice(1);
                const result = require(modulePath).claim(root, { at: Number(at), worker: "fixture-replacement" });
                process.stdout.write(JSON.stringify(result));
            `, path.join(distribution, "agent/os/TaskStore"), store, String(since + 10_000)], { encoding: "utf8" });
            assert.equal(JSON.parse(replacement), null, "replacement settles the durable proof without claiming another attempt");
            assert.equal(queue.finish(store, row.id, held.lease.token, true, since + 10_001), false);
        });

        // A fresh process has no live Run context but can read the durable, redacted trace.
        const local = (command, id) => JSON.parse(execFileSync(process.execPath, [path.join(distribution, "bin/agent-os-catalog.js"), store, command, id], { encoding: "utf8" }));
        const trace = id => local("trace", id);
        const before = fs.readFileSync(path.join(store, "tasks.json"));
        for (const receipt of [first, second]) {
            const diagnostic = trace(receipt.task_id);
            assert.equal(diagnostic.runId, receipt.run_id);
            assert.equal(diagnostic.correlationId, receipt.correlation_id);
            assert.deepEqual(diagnostic.scope, { kind: "project", id: receipt.project_id });
            assert.equal(diagnostic.status, "completed");
            assert.equal(diagnostic.attempts.length, 1);
            assert.equal(diagnostic.attempts[0].checkpointRecorded, true);
            const [assignment] = diagnostic.assignmentHistory.entries;
            assert.equal(diagnostic.assignmentHistory.schemaVersion, 1);
            assert.equal(diagnostic.assignmentHistory.priorAttemptCount, 0);
            assert.match(assignment.id, /^assignment-/);
            assert.equal(assignment.attemptId, diagnostic.attempts[0].attemptId);
            assert.equal(assignment.worker, diagnostic.attempts[0].worker);
            assert.equal(assignment.assignedAt, diagnostic.attempts[0].startedAt);
            assert.doesNotMatch(JSON.stringify(diagnostic), /synthetic-request-key01|fixture private Run input|lease|digest/i);
            const completed = local("report", receipt.task_id);
            assert.equal(completed.schemaVersion, 1);
            assert.equal(completed.taskId, diagnostic.taskId);
            assert.deepEqual(completed.scope, diagnostic.scope);
            assert.equal(completed.attempt.id, diagnostic.attempts[0].attemptId);
            assert.equal(completed.attempt.outcome, diagnostic.attempts[0].outcome);
            assert.equal(completed.phase, "complete");
            assert.equal(completed.evidence.binding, "task-and-attempt-v1");
            assert.deepEqual(completed.changedFiles, []);
            assert.deepEqual(completed.remaining, []);
            assert.equal(completed.nextWake, null);
            const events = diagnostic.validationEvents;
            assert.deepEqual(events.map(event => [event.name, event.attemptId]),
                [[names.admission, null], [names.proof, completed.attempt.id], [names.completion, completed.attempt.id]]);
            assert.equal(new Set(events.map(event => event.id)).size, 3);
            assert.ok(events.every(event => event.runId === receipt.run_id && event.projectId === receipt.project_id && event.taskId === receipt.task_id &&
                event.correlationId === receipt.correlation_id));
            assert.equal(events[2].at, diagnostic.attempts[0].endedAt);
        }
        const captured = trace(first.task_id).validationEvents.at(-1);
        let acceptedByReader = 0;
        let failedReaderRuns = 0;
        const fail = () => { failedReaderRuns++; throw new Error("private fixture listener failure"); };
        const read = entry => { assert.deepEqual(entry, captured); assert.ok(Object.isFrozen(entry)); acceptedByReader++; };
        assert.deepEqual(await deliverCommitted(store, first.task_id, captured.id, [fail, async () => { throw new Error("rejected reader"); }, read]), [false, false, true]);
        assert.equal(failedReaderRuns, 1, "the reader is not silently retried");
        assert.equal(acceptedByReader, 1, "another reader's failure does not suppress delivery");
        assert.deepEqual(await deliverCommitted(store, first.task_id, captured.id, [entry => assert.deepEqual(entry, captured)]), [true]);
        assert.equal(acceptedByReader, 1, "explicit retry does not redeliver to the reader that succeeded");
        await assert.rejects(() => deliverCommitted(store, second.task_id, captured.id, [read]), { code: "OS_VALIDATION_EVENT_NOT_FOUND" });
        await assert.rejects(() => deliverCommitted(store, first.task_id, captured.id + "\n", [read]), { code: "OS_VALIDATION_EVENT_INPUT" });
        assert.equal(acceptedByReader, 1);
        assert.deepEqual(fs.readFileSync(path.join(store, "tasks.json")), before);
        const original = JSON.parse(before);
        const earlier = structuredClone(original);
        delete earlier.tasks.find(row => row.id === first.task_id).validationEvents;
        assert.equal(queue.verify(earlier).tasks.find(row => row.id === first.task_id).validationEvents, undefined);
        original.tasks.find(row => row.id === first.task_id).validationEvents[0].projectId = b;
        assert.throws(() => queue.verify(original), { code: "OS_TASK_STORE_INVALID" });
        const [recovered] = trace(first.task_id).attempts;
        assert.notEqual(trace(first.task_id).assignmentHistory.entries[0].id, trace(second.task_id).assignmentHistory.entries[0].id);
        assert.equal(recovered.attemptId, firstAttempt);
        assert.equal(recovered.outcome, "recovered");
        assert.equal(trace(existing).runId, undefined);
        assert.deepEqual(queue.read(store).tasks.find(row => row.id === existing), oldRow);
        assert.deepEqual(fs.readdirSync(records[a].rootPath), []);
        assert.deepEqual(fs.readdirSync(records[b].rootPath), []);
        assert.deepEqual(fs.readdirSync(store), ["tasks.json"]);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("a linked validation retains its due time through scheduler stop and accepts one trusted local wake", { timeout: 15_000 }, async () => {
    const { execFileSync } = require("node:child_process");
    const { waitFor } = require("../helpers/wait-for");
    const { runManager } = require(path.join(distribution, "agent/runtime/RunManager"));
    const { restrict } = require(path.join(distribution, "agent/runtime/RunProjectAccess"));
    const { createProjectContext } = require(path.join(distribution, "agent/projects/ProjectContext"));
    const { load, save } = require(path.join(distribution, "agent/projects/ProjectStore"));
    const { admitFromCurrentRun } = require(path.join(distribution, "agent/os/ProjectValidationAdmission"));
    const { watchQueue } = require(path.join(distribution, "agent/os/WorkerDaemon"));
    const { readWorkerObservation } = require(path.join(distribution, "agent/os/WorkerObservation"));
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agent-os-linked-due-"));
    let daemon;
    try {
        const store = path.join(root, "catalog"), registry = path.join(root, "projects.json"), projectRoot = path.join(root, "workspace");
        fs.mkdirSync(projectRoot);
        save({ projects: { [a]: { id: a, rootPath: projectRoot, dataRoot: path.join(root, "data") } } }, registry);
        const run = () => runManager.createRun({ project: createProjectContext(load(registry).projects[a]), projectAccess: restrict(a) });
        const local = (...args) => JSON.parse(execFileSync(process.execPath, [path.join(distribution, "bin/agent-os-catalog.js"), store, ...args], { encoding: "utf8", timeout: 5000 }));
        const file = path.join(store, "tasks.json");
        const readyAt = Date.now() + 3_600_000, eventId = "fixture-local-ready";
        const receipt = await runManager.execute(run(), () => {
            for (const schedule of [{ readyAt: "tomorrow" }, { readyAt, at: 1 }, { readyAt: readyAt + 25 * 3_600_000 }, {}]) {
                assert.throws(() => admitFromCurrentRun(store, a, submitBody(a), schedule), { code: "OS_PROJECT_VALIDATION_DUE_TIME" });
            }
            assert.deepEqual(queue.read(store).tasks, []);
            const staged = admitFromCurrentRun(store, a, submitBody(a), { readyAt });
            assert.deepEqual(admitFromCurrentRun(store, a, submitBody(a), { readyAt }), staged);
            assert.throws(() => admitFromCurrentRun(store, a, submitBody(a), { readyAt: readyAt - 1 }), { code: "OS_TASK_REQUEST_CONFLICT" });
            return staged;
        });
        const id = receipt.task_id;
        const expected = { at: readyAt, taskId: id, wakeId: id, reason: "ready-at" };
        assert.deepEqual(queue.nextWake(store), expected);
        assert.equal(queue.claim(store, { at: readyAt - 1, worker: "fixture-clock" }), null);
        const preStop = fs.readFileSync(file);
        daemon = watchQueue(store);
        await waitFor(() => readWorkerObservation(store), { label: "first durable scheduler check", timeoutMs: 5000 });
        daemon.stop();
        await daemon.stopped;
        daemon = null;
        assert.deepEqual(fs.readFileSync(file), preStop);
        assert.deepEqual(local("report", id).nextWake, expected, "cold process sees the original due time after the scheduler stops");
        assert.equal(local("work-once"), null);
        assert.equal(local("pause", id).changed, true);
        const held = fs.readFileSync(file);
        assert.equal(local("report", id).nextWake, null);
        assert.deepEqual(local("wake", id, eventId), { changed: false });
        assert.deepEqual(fs.readFileSync(file), held);
        assert.equal(local("resume", id).changed, true);
        assert.deepEqual(local("report", id).nextWake, expected);
        assert.deepEqual(local("wake", id, eventId), { changed: true });
        const woken = local("report", id).nextWake;
        assert.equal(woken.wakeId, eventId);
        assert.equal(woken.reason, "operator-event");
        assert.ok(woken.at < readyAt);
        const afterSignal = fs.readFileSync(file);
        assert.deepEqual(local("wake", id, eventId), { changed: false });
        assert.deepEqual(local("wake", id, "different-local-event"), { changed: false });
        assert.deepEqual(fs.readFileSync(file), afterSignal);
        assert.deepEqual(local("work-once"), { taskId: id, accepted: true });
        const trace = local("trace", id);
        assert.equal(trace.runId, receipt.run_id);
        assert.equal(trace.correlationId, receipt.correlation_id);
        assert.equal(trace.attempts.length, 1);
        assert.equal(trace.attempts[0].outcome, "completed");
        assert.equal(queue.nextWake(store).reason, "idle");
        assert.equal(local("work-once"), null);
        assert.deepEqual(fs.readdirSync(projectRoot), []);
        await runManager.execute(run(), () => {
            const past = { readyAt: Date.now() - 1000 };
            const staged = admitFromCurrentRun(store, a, submitBody(a), past);
            assert.deepEqual(admitFromCurrentRun(store, a, submitBody(a), past), staged, "overdue replay still returns its receipt");
            const at = Date.now();
            const claim = queue.claim(store, { at, worker: "fixture-expiring", leaseMs: 20 });
            assert.equal(claim.id, staged.task_id);
            assert.equal(queue.claim(store, { at: at + 20, worker: "fixture-replacement" }), null);
            const backoff = queue.nextWake(store);
            assert.equal(backoff.reason, "retry-or-resume");
            const beforeNoop = fs.readFileSync(file);
            assert.equal(queue.requestWake(store, staged.task_id, "skip-fixture-retry", at + 21), false);
            assert.deepEqual(queue.nextWake(store), backoff);
            assert.deepEqual(fs.readFileSync(file), beforeNoop);
        });
    } finally {
        try { if (daemon) { daemon.stop(); await daemon.stopped; } }
        finally { fs.rmSync(root, { recursive: true, force: true }); }
    }
});

test("linked assignment history survives a prior snapshot and is distinct from retry authority", async () => {
    const { runManager } = require(path.join(distribution, "agent/runtime/RunManager"));
    const { restrict } = require(path.join(distribution, "agent/runtime/RunProjectAccess"));
    const { createProjectContext } = require(path.join(distribution, "agent/projects/ProjectContext"));
    const { admitFromCurrentRun } = require(path.join(distribution, "agent/os/ProjectValidationAdmission"));
    const { trace } = require(path.join(distribution, "agent/os/TaskReport"));
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agent-os-assignment-history-"));
    try {
        const store = path.join(root, "preview");
        assert.deepEqual(queue.read(store).tasks, []);
        const context = runManager.createRun({ project: createProjectContext({ id: a, rootPath: root, dataRoot: root }), projectAccess: restrict(a) });
        const { task_id: id } = await runManager.execute(context, () => admitFromCurrentRun(store, a, submitBody(a)));
        const read = () => queue.read(store).tasks[0];
        const created = read().createdAt;
        const first = queue.claim(store, { at: created, leaseMs: 10, worker: "old-worker" });
        assert.equal(first.id, id);
        const file = path.join(store, "tasks.json");
        const previous = JSON.parse(fs.readFileSync(file));
        delete previous.tasks[0].assignmentHistory;
        const oldBytes = JSON.stringify(previous);
        fs.writeFileSync(file, oldBytes);
        assert.equal(trace(store, id).assignmentHistory, undefined);
        assert.equal(fs.readFileSync(file, "utf8"), oldBytes);

        assert.equal(queue.claim(store, { at: created + 9, worker: "contender" }), null);
        assert.equal(queue.claim(store, { at: created + 10, worker: "replacement" }), null);
        assert.equal(queue.heartbeat(store, id, first.lease.token, created + 10), false);
        assert.equal(queue.nextWake(store).at, created + 510);
        assert.equal(queue.requestWake(store, id, "too-early", created + 11), false);
        assert.equal(queue.claim(store, { at: created + 509, worker: "replacement" }), null);
        const attempt = queue.claim(store, { at: created + 510, leaseMs: 10, worker: "replacement" });
        const [assignment] = trace(store, id).assignmentHistory.entries;
        assert.deepEqual(trace(store, id).assignmentHistory, { schemaVersion: 1, priorAttemptCount: 1, entries: [assignment] });
        assert.equal(assignment.attemptId, activeAttempt(attempt).id);
        assert.equal(queue.heartbeat(store, id, assignment.id, created + 511), false, "Assignment ID is not the lease");
        assert.equal(queue.finish(store, id, first.lease.token, false, created + 511), false);
        assert.equal(queue.checkpoint(store, id, attempt.lease.token, { attemptId: assignment.attemptId, digest: digestManifest(attempt.manifest) }, created + 511), true);
        assert.equal(queue.finish(store, id, attempt.lease.token, true, created + 512), true);
        const cold = trace(store, id);
        assert.equal(cold.runId, context.runId);
        assert.deepEqual(cold.attempts.map(row => row.outcome), ["interrupted", "completed"]);
        assert.deepEqual(cold.assignmentHistory.entries, [assignment]);
        assert.deepEqual(queue.list(store).map(row => row.assignmentHistory), [undefined]);

        const committed = fs.readFileSync(file);
        const invalid = JSON.parse(committed);
        invalid.tasks[0].assignmentHistory.entries[0].attemptId = activeAttempt(first).id;
        assert.throws(() => queue.verify(invalid), { code: "OS_TASK_STORE_INVALID" });
        assert.deepEqual(fs.readFileSync(file), committed);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("unmounted admission binds only the exact existing Session, source Run and turn", async () => {
    const { execFileSync } = require("node:child_process");
    const { runManager } = require(path.join(distribution, "agent/runtime/RunManager"));
    const { restrict } = require(path.join(distribution, "agent/runtime/RunProjectAccess"));
    const { createProjectContext } = require(path.join(distribution, "agent/projects/ProjectContext"));
    const { emit } = require(path.join(distribution, "agent/events"));
    const sessions = require(path.join(distribution, "agent/persistence/SessionRepository"));
    const { admitFromCurrentRun, admitFromCurrentSession, status } = require(path.join(distribution, "agent/os/ProjectValidationAdmission"));
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agent-os-session-link-"));
    const state = path.join(root, "data-a"), sibling = path.join(root, "data-b"), store = path.join(root, "preview");
    const turnId = `turn-${Date.now()}-1`;
    const secretMarker = "private synthetic session body";
    const session = sessions.emptySession();
    const sessionPath = sessions.sessionPath(session.id, state);
    const prior = process.env.SESSIONS_ENABLED;
    process.env.SESSIONS_ENABLED = "true";
    const options = { project: createProjectContext({ id: a, rootPath: root, dataRoot: state }), projectAccess: restrict(a), turnId };
    const makeRun = () => runManager.createRun(options);
    const run = makeRun();
    const unavailable = { code: "OS_PROJECT_VALIDATION_SESSION" };
    const admit = (id = session.id) => admitFromCurrentSession(store, a, submitBody(a), id);
    let accepted, saved;
    try {
        assert.throws(() => admit(), { code: "OS_PROJECT_VALIDATION_RUN_SCOPE" });
        await runManager.execute(run, async () => {
            const message = { role: "user", turn_id: turnId, content: secretMarker };
            const owner = emit("session:message", { session: session.id, project_id: a, background: true, message });
            const start = emit("run:start", { turn_id: turnId, task: secretMarker, continued: false });
            assert.equal(start.project_id, a);
            assert.equal(start.run_id, run.runId);
            assert.throws(() => admit(), unavailable, "there is no saved Session yet");
            assert.throws(() => admit("not-source-issued"), unavailable);
            Object.assign(session, { project_id: a, messages: [message], events: [owner, start] });
            sessions.saveSession(session, sibling);
            assert.throws(() => admit(), unavailable, "same Session ID in a separate root is not used");
            sessions.saveSession(session, state);
            saved = fs.readFileSync(sessionPath);
            for (const change of [
                draft => { delete draft.version; }, draft => { delete draft.id; }, draft => { draft.project_id = b; },
                draft => { draft.events[0].session = sessions.emptySession().id; }, draft => { draft.events[1].project_id = b; },
                draft => { draft.events[1].run_id = makeRun().runId; }, draft => { draft.events[1].turn_id = `${turnId}0`; },
                draft => { draft.events.push({ ...draft.events[1], run_id: makeRun().runId }); },
                draft => { draft.messages = []; }
            ]) {
                const changed = JSON.parse(saved);
                change(changed);
                fs.writeFileSync(sessionPath, JSON.stringify(changed));
                assert.throws(() => admit(), unavailable);
                assert.equal(fs.existsSync(store), false, "a refused reference must not allocate a preview state directory");
            }
            fs.writeFileSync(sessionPath, saved);
            const copied = { ...session, id: sessions.emptySession().id };
            sessions.saveSession(copied, state);
            assert.throws(() => admit(copied.id), unavailable, "copying events does not change their source Session identity");
            process.env.SESSIONS_ENABLED = "false";
            assert.throws(() => admit(), unavailable);
            process.env.SESSIONS_ENABLED = "true";
            accepted = admit();
            assert.deepEqual(admit(), accepted);
            assert.throws(() => admitFromCurrentRun(store, a, submitBody(a)), { code: "OS_TASK_REQUEST_CONFLICT" });
            assert.equal(await status(store, a, accepted.task_id), null, "the existing HTTP projection does not expose the private binding");
        });
        await runManager.execute(makeRun(), () => assert.throws(() => admit(), unavailable, "a later Run cannot use an older Run's turn record"));
        assert.equal((await workOnce(store, { includeOutcome: true })).accepted, true);
        const local = JSON.parse(execFileSync(process.execPath, [path.join(distribution, "bin/agent-os-catalog.js"), store, "trace", accepted.task_id], { encoding: "utf8" }));
        assert.deepEqual(local.sessionRef, { schemaVersion: 1, sessionId: session.id, turnId });
        assert.equal(local.runId, run.runId);
        assert.deepEqual(local.scope, { kind: "project", id: a });
        assert.equal(local.status, "completed");
        assert.equal(queue.list(store)[0].sessionRef, undefined);
        assert.doesNotMatch(JSON.stringify(local), new RegExp(secretMarker));
        assert.doesNotMatch(fs.readFileSync(path.join(store, "tasks.json"), "utf8"), new RegExp(secretMarker));
        assert.deepEqual(fs.readFileSync(sessionPath), saved);
        assert.deepEqual(fs.readdirSync(store), ["tasks.json"]);
    } finally {
        if (prior === undefined) delete process.env.SESSIONS_ENABLED;
        else process.env.SESSIONS_ENABLED = prior;
        fs.rmSync(root, { recursive: true, force: true });
    }
});

test("explicit completion view is bound to one committed validation, durable and replay-safe without waking work", { timeout: 10_000 }, async t => {
    const { execFileSync } = require("node:child_process");
    const { RunManager, runManager } = require(path.join(distribution, "agent/runtime/RunManager"));
    const { restrict } = require(path.join(distribution, "agent/runtime/RunProjectAccess"));
    const { createProjectContext } = require(path.join(distribution, "agent/projects/ProjectContext"));
    const { admitFromCurrentRun } = require(path.join(distribution, "agent/os/ProjectValidationAdmission"));
    const { trace } = require(path.join(distribution, "agent/os/TaskReport"));
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agent-os-validation-view-"));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const store = path.join(root, "private-queue");
    const workspace = path.join(root, "project");
    fs.mkdirSync(workspace);
    const project = createProjectContext({ id: a, name: "fixture project", rootPath: workspace });
    const run = runManager.createRun({ project, projectAccess: restrict(a), task: "synthetic validation view" });
    assert.ok(runManager instanceof RunManager);
    let admitted;
    await runManager.execute(run, () => { admitted = admitFromCurrentRun(store, a, submitBody(a)); });
    const chosen = { taskId: admitted.task_id, projectId: a, runId: admitted.run_id };
    const [admission] = trace(store, chosen.taskId).validationEvents;
    assert.equal(queue.recordValidationView(store, { ...chosen, eventId: admission.id }), null);
    assert.deepEqual(await workOnce(store), { taskId: chosen.taskId, accepted: true });
    const finished = trace(store, chosen.taskId), completion = finished.validationEvents.at(-1);
    assert.equal(finished.status, "completed");
    const exact = { ...chosen, eventId: completion.id };
    const before = fs.readFileSync(path.join(store, "tasks.json"));
    for (const invalid of [{ ...exact, projectId: b }, { ...exact, eventId: admission.id }, { ...exact, taskId: "bad" }, { ...exact, arbitrary: true }]) {
        assert.equal(queue.recordValidationView(store, invalid), null);
    }
    assert.equal(queue.recordValidationView(store, exact, completion.at - 1), null);
    assert.deepEqual(fs.readFileSync(path.join(store, "tasks.json")), before);
    const recorded = queue.recordValidationView(store, exact, completion.at + 1);
    assert.match(recorded.id, /^valview1\.[0-9a-f]{64}$/);
    assert.equal(recorded.eventId, completion.id);
    const after = fs.readFileSync(path.join(store, "tasks.json"));
    assert.deepEqual(queue.recordValidationView(store, exact, completion.at + 5), recorded);
    assert.deepEqual(fs.readFileSync(path.join(store, "tasks.json")), after);
    assert.equal(queue.list(store)[0].validationView, undefined, "existing task listing keeps its shape");
    const cold = JSON.parse(execFileSync(process.execPath, [path.join(distribution, "bin/agent-os-catalog.js"), store, "trace", chosen.taskId], { encoding: "utf8" }));
    assert.deepEqual(cold.validationView, recorded);
    assert.deepEqual(cold.attempts, finished.attempts);
    assert.deepEqual(cold.validationEvents, finished.validationEvents);
    assert.equal(await workOnce(store), null, "receipt does not rearm or dispatch anything");
    const invalid = JSON.parse(after);
    invalid.tasks[0].validationView.eventId = admission.id;
    assert.throws(() => queue.verify(invalid), { code: "OS_TASK_STORE_INVALID" });
});
