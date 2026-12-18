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
