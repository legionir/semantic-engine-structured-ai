"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const Ajv = require("ajv");
const { routes, schemaVersion, middlewareErrors } = require("../../agent/os/HttpContract");
const { ROUTES } = require("../../web/server/RouteInventory");
const { bootApp } = require("../../ci/visual/harness");
const catalog = require("../../agent/os/Catalog");
const queue = require("../../agent/os/TaskStore");
const { workOnce } = require("../../agent/os/TaskRunner");
const card = require("../../docs/agent-os/example-card.json");
const widget = require("../../agent/os/WidgetImport");

const admin = "fixture-contract-console-admin";
const limited = "fixture-contract-project-reader";
const password = "fixture-contract-console-password";
const first = "prj-contract-first";
const second = "prj-contract-second";
const jobId = "00000000-0000-4000-8000-000000000001";
const check = new Ajv({ strict: true, ownProperties: true });
const key = ({ method, path: route }) => `${method} ${route}`;

function conforms(schema, body, label) {
    const validate = check.compile(schema);
    assert.equal(validate(body), true, `${label}: ${check.errorsText(validate.errors)}`);
    return body;
}

test("the versioned contract compiles and covers every preview method/path", () => {
    const projectRoutes = new Set(["agents", "jobs", "desktop-summary", "configuration-summary", "memory-summary"]);
    const expected = ROUTES.filter(row => row.path.startsWith("/api/agent-os/v1/") || row.path.startsWith("/api/projects/:projectId/manifest-validation") || (
        row.method === "GET" && row.path.startsWith("/api/projects/:projectId/") && projectRoutes.has(row.path.split("/").at(-1))
    ));
    assert.equal(schemaVersion, 1);
    assert.equal(expected.length, 24);
    const keys = Array.from(new Set(Object.values(routes).map(key))).sort();
    assert.deepEqual(keys, expected.map(key).sort());
    assert.equal(Object.keys(routes).length, 25, "desktop summary has an independent tagged projection");
    for (const route of Object.values(routes)) {
        for (const schema of [route.success, ...Object.values(route.errors), route.request?.body, route.request?.query].filter(Boolean)) check.compile(schema);
        assert.equal(check.validate(route.success, { schemaVersion: 1, unexpected: true }), false);
    }
    for (const route of Object.values(routes).filter(row => row.method === "PUT")) {
        assert.equal(route.request.mode, "compare-and-save");
        assert.equal(route.request.replay, "stale-revision-409");
    }
});

test("existing declared successes, auth boundaries and write replay over live HTTP", async () => {
    Object.assign(process.env, {
        AGENT_CONSOLE_PASSWORD_REQUIRED: "true", AGENT_CONSOLE_PASSWORD: password, AGENT_OS_ENABLE_OWNER_DESKTOP: "1", AGENT_OS_ENABLE_NOTES: "1", AGENT_OS_ENABLE_DESKTOP_THEMES: "1",
        AGENT_CONSOLE_TOKENS: JSON.stringify({ [limited]: { allowedProjects: [first], permissions: ["project:read"] } })
    });
    let root;
    const app = await bootApp(admin, { seedDataHome(home) {
        root = path.join(home, "catalog");
        const { glass } = require("./fixtures/theme");
        const digest = require("../../agent/os/theme/Maker").check(glass).bundleDigest;
        require("../../agent/os/theme/Store").admit(glass, digest, "http-contract", path.join(home, "agent-os-appearance"));
        process.env.AGENT_OS_DECLARATIVE_CATALOG = root;
        process.env.PROJECTS_ROOT = path.join(home, "projects");
        fs.writeFileSync(path.join(home, "console-jobs.json"), JSON.stringify({ version: 1, records: [
            { job_id: jobId, project_id: first, status: "done", finished_at: 1797525792000 }
        ] }));
    } });
    try {
        const auth = credential => ({ authorization: `Bearer ${credential}` });
        async function call(route, { headers, method = "GET", input } = {}) {
            return fetch(app.base + route, { method, headers: { origin: app.base, ...headers, ...(input === undefined ? {} : { "content-type": "application/json" }) },
                body: input === undefined ? undefined : JSON.stringify(input), signal: AbortSignal.timeout(5000) });
        }
        for (const id of [first, second]) {
            const record = await call("/api/projects", { headers: auth(admin), method: "POST", input: { id, name: id, folder: id, createIfMissing: true, autoStart: false } });
            assert.equal(record.status, 201, await record.clone().text());
            const { project } = await record.json();
            const agents = path.join(project.rootPath, ".agent", "agents");
            fs.mkdirSync(agents, { recursive: true });
            fs.writeFileSync(path.join(agents, "fixture-agent.md"), "---\nname: fixture-agent\ndescription: fixture\ntools: []\n---\nValidate fixture.\n");
        }
        const meta = { actor: "fixture", correlationId: "http-contract-fixture" };
        catalog.register(root, card, meta);
        catalog.register(root, widget.manifestForWidget({ id: "fixture-note", title: "Fixture note", section: "Fixture", text: "One" }, "fixture-note"), meta);
        const sys = queue.enqueue(root, card);
        assert.deepEqual(await workOnce(root), { taskId: sys, accepted: true });
        const ownManifest = { ...card, scope: { kind: "project", id: first } };
        const ownTask = queue.enqueue(root, ownManifest);
        const attempt = await workOnce(root, { includeOutcome: true });
        assert.equal(attempt.taskId, ownTask);
        assert.equal(attempt.outcome, "completed");
        const heldTask = queue.enqueue(root, ownManifest, { holdForReview: true });
        const runtime = require("../../agent/agent");
        runtime.events.emit("approval:resolved", { project_id: first, approved: true });

        const login = await call("/auth/login", { method: "POST", input: { password } });
        assert.equal(login.status, 200);
        const cookie = login.headers.get("set-cookie").split(";")[0];
        const inputs = {
            saveNotes: { revision: 0, text: "Fixture note" },
            saveOwner: { revision: 0, layout: { spaces: ["space-1"], selected: "space-1",
                windows: [{ id: `project:${first}`, space: "space-1", bounds: { x: 9, y: 9, w: 424, h: 450 }, maximized: false, minimized: false }],
                pins: [`card:${card.id}`, "built-in:files", "built-in:package-files"] }, restoreOnSignIn: false }
        };
        for (const [name, route] of Object.entries(routes).filter(([name, item]) => !name.startsWith("theme") && !item.path.includes("/manifest-validation"))) {
            const p = id => route.path.replace(":projectId", id) + (name === "projectWorker" ? "?view=manifest-validation" : "");
            const input = inputs[name];
            if (route.request?.body) conforms(route.request.body, input, `${name} input`);
            if (route.request?.query) conforms(route.request.query, name === "projectWorker" ? { view: "manifest-validation" } : {}, `${name} query`);
            const context = { method: route.method, input };
            const denied = await call(p(first), context);
            assert.equal(denied.status, 401, name);
            conforms(route.errors[401], await denied.json(), `${name} signed out`);
            const scopePath = p(route.auth === "exact-project-read" ? second : first);
            const refused = await call(scopePath, { ...context, headers: auth(limited) });
            assert.equal(refused.status, 403, name);
            conforms(route.errors[403], await refused.json(), `${name} scoped denial`);
            if (route.auth === "owner-password-session") {
                const master = await call(p(first), { ...context, headers: auth(admin) });
                assert.equal(master.status, 403, `${name} requires password session even for a Console admin`);
                conforms(route.errors[403], await master.json(), `${name} bearer denial`);
            }
            const headers = route.auth === "owner-password-session" ? { cookie } : auth(route.auth === "exact-project-read" ? limited : admin);
            const allowed = () => call(p(first), { ...context, headers });
            const response = await allowed();
            const body = await response.json();
            assert.equal(response.status, route.successStatus, `${name}: ${JSON.stringify(body)}`);
            assert.equal(response.headers.get("cache-control"), "no-store", name);
            conforms(route.success, body, name);
            assert.equal(check.validate(route.success, { ...body, unexpected: true }), false, `${name} projection excludes undeclared fields`);
            if (name === "validation") {
                assert.deepEqual(body.daemonObservation, { state: "not-reported", lastCheckedAt: null });
                assert.equal(check.validate(route.success, { ...body, daemonObservation: { state: "recent", lastCheckedAt: null } }), false);
                assert.equal(check.validate(route.success, { ...body, daemonObservation: { ...body.daemonObservation, worker: "fixture" } }), false);
            }
            if (name === "projectWorker") {
                assert.equal(body.tasks.find(row => row.task_id === ownTask).last_attempt_id, attempt.attemptId);
                assert.equal(body.tasks.find(row => row.task_id === heldTask).last_attempt_id, null);
                const redacted = body.tasks.map(row => ({ ...row, attempt_secret: "fixture" }));
                assert.equal(check.validate(route.success, { ...body, tasks: redacted }), false);
            }
            const rows = { cards: "cards", history: "events", validation: "tasks", projectWorker: "tasks", agents: "agents", jobs: "jobs", desktop: "events" };
            if (rows[name]) assert.ok(body[rows[name]].length > 0, `${name} nested rows exercised`);
            if (input) {
                const replay = await allowed();
                assert.equal(replay.status, 409, name);
                conforms(route.errors[409], await replay.json(), `${name} stale replay`);
                const unchanged = await call(p(first), { ...context, headers, input: { ...input, revision: body.revision } });
                assert.equal(unchanged.status, 200, name);
                assert.deepEqual(conforms(route.success, await unchanged.json(), `${name} revision retry`), body);
            }
        }
        const themeHeaders = { cookie };
        for (const [scope, basePath] of [["Desktop", routes.themeDesktop.path], ["Project", routes.themeProject.path.replace(":projectId", first)]]) {
            const key = `theme${scope}`;
            const get = async () => conforms(routes[key].success, await (await call(basePath, { headers: themeHeaders })).json(), key);
            const state = await get();
            const themeDigest = state.catalog[0].digest;
            const input = conforms(routes[`${key}Preview`].request.body, { action: "activate", revision: state.revision,
                bundle: themeDigest, overrides: { light: {}, dark: {} } }, `${key} staged input`);
            const previewPath = basePath + "/preview";
            const denied = await call(previewPath, { method: "POST", headers: auth(admin), input });
            assert.equal(denied.status, 403);
            conforms(routes[`${key}Preview`].errors[403], await denied.json(), `${key} bearer denial`);
            const staged = await call(previewPath, { method: "POST", headers: themeHeaders, input });
            assert.equal(staged.status, 200);
            const ticket = conforms(routes[`${key}Preview`].success, await staged.json(), `${key} preview`);
            assert.equal((await get()).current, null);
            const resource = await call(ticket.preview.css, { headers: themeHeaders });
            assert.ok(routes[`${key}File`].successMediaTypes.includes(resource.headers.get("content-type")));
            assert.equal(resource.headers.get("cache-control"), "private, no-store");
            assert.ok((await resource.text()).includes(ticket.preview.mountId));
            const save = conforms(routes[`${key}Save`].request.body, { revision: ticket.revision, action: "commit", ticket: ticket.ticket }, `${key} save input`);
            const saved = await call(basePath, { method: "PUT", headers: themeHeaders, input: save });
            assert.equal(saved.status, 200);
            assert.equal(conforms(routes[`${key}Save`].success, await saved.json(), `${key} saved`).current.id, ticket.preview.id);
            const replay = await call(basePath, { method: "PUT", headers: themeHeaders, input: save });
            assert.equal(replay.status, 409);
            conforms(routes[`${key}Save`].errors[409], await replay.json(), `${key} stale replay`);
        }
        const observationFile = path.join(root, "worker-observation.json");
        for (const [timestamp, expected] of [[Date.now(), "recent"], [Date.now() - 60_000, "stale"], [Date.now() + 60_000, "unavailable"]]) {
            fs.writeFileSync(observationFile, JSON.stringify({ schemaVersion: 1, lastCheckedAt: timestamp }), { mode: 0o600 });
            const response = await call(routes.validation.path, { headers: auth(admin) });
            assert.equal(response.status, 200);
            const body = conforms(routes.validation.success, await response.json(), `validation observation ${expected}`);
            assert.deepEqual(body.daemonObservation, { state: expected, lastCheckedAt: expected === "unavailable" ? null : timestamp });
        }
        const slots = { configured: 4, inUse: 1, peakObserved: 3 };
        const lastCheckedAt = Date.now() - 60_000;
        fs.writeFileSync(observationFile, JSON.stringify({ schemaVersion: 2, lastCheckedAt, slots }), { mode: 0o600 });
        const measured = await call(routes.validation.path, { headers: auth(admin) });
        assert.equal(measured.status, 200);
        const report = conforms(routes.validation.success, await measured.json(), "validation historical slots");
        assert.deepEqual(report.daemonObservation, { state: "stale", lastCheckedAt, slots });
        for (const invalid of [{ ...slots, inUse: 4 }, { ...slots, configured: 2 }, { ...slots, pid: 100 }]) {
            assert.equal(check.validate(routes.validation.success, { ...report, daemonObservation: { ...report.daemonObservation, slots: invalid } }), false);
        }
        const crossOrigin = await call(routes.saveOwner.path, { method: "PUT", headers: { cookie, origin: "http://fixture.invalid" }, input: inputs.saveOwner });
        assert.equal(crossOrigin.status, 403);
        conforms(middlewareErrors[403], await crossOrigin.json(), "cross-origin middleware refusal");
        const invalidPage = await call(`${routes.cards.path}?limit=51`, { headers: auth(admin) });
        assert.equal(invalidPage.status, 400);
        conforms(routes.cards.errors[400], await invalidPage.json(), "invalid cards page");
        const duplicateFilter = await call(`${routes.projectWorker.path.replace(":projectId", first)}?view=manifest-validation&view=manifest-validation`, { headers: auth(admin) });
        assert.equal(duplicateFilter.status, 400);
        conforms(routes.projectWorker.errors[400], await duplicateFilter.json(), "invalid exact-project view query");
        const invalidNote = await call(routes.saveNotes.path, { method: "PUT", headers: auth(admin), input: { ...inputs.saveNotes, path: "fixture-path" } });
        assert.equal(invalidNote.status, 400);
        conforms(routes.saveNotes.errors[400], await invalidNote.json(), "undeclared Notes input");
        const savedOwner = await call(routes.owner.path, { headers: { cookie } });
        const owner = conforms(routes.owner.success, await savedOwner.json(), "saved owner targets");
        assert.deepEqual(owner.targets.projects.map(row => row.id), [first]);
        assert.deepEqual(owner.targets.cards.map(row => row.id), [card.id]);
        assert.deepEqual(owner.layout.pins, inputs.saveOwner.layout.pins);
    } finally { await app.close(); }
});
