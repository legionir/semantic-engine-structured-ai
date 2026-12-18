"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const { bootApp } = require("../../ci/visual/harness");
const { terminalFixture } = require("../../ci/visual/agent-os-terminal");
const { waitFor } = require("../helpers/wait-for");

const token = "synthetic-terminal-audit-admin";
const reader = "synthetic-terminal-audit-reader";
const password = "synthetic-terminal-audit-password";
const one = "prj-terminal-audit-a", two = "prj-terminal-audit-b";
const adapterError = "private synthetic adapter diagnostic";
const inputMarker = "synthetic-not-a-command-café";
const outputMarker = "synthetic-fake-process-output";

function client(base, auth = { authorization: `Bearer ${token}` }) {
    return async (route, { method = "GET", input, status = 200 } = {}) => {
        const headers = { origin: base, ...auth };
        if (input !== undefined) headers["content-type"] = "application/json";
        const response = await fetch(base + route, { method, headers, body: input === undefined ? undefined : JSON.stringify(input), signal: AbortSignal.timeout(5000) });
        const body = await response.json();
        assert.equal(response.status, status, JSON.stringify(body));
        return { body, cookie: response.headers.get("set-cookie")?.split(";")[0] };
    };
}

async function setup(t, passwordRequired = false) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agent-os-terminal-audit-"));
    const pty = terminalFixture();
    const start = pty.options.ptyModule.spawn;
    const before = { ...process.env };
    let app;
    t.after(async () => {
        try { if (app) await app.close(); }
        finally {
            for (const key of Object.keys(process.env)) if (!Object.hasOwn(before, key)) delete process.env[key];
            Object.assign(process.env, before);
            fs.rmSync(root, { recursive: true, force: true });
        }
    });
    const fail = { on: false };
    pty.options.ptyModule.spawn = (...args) => {
        if (fail.on) throw new Error(adapterError);
        return start(...args);
    };
    app = await bootApp(token, { terminal: pty.options, seedDataHome() {
        Object.assign(process.env, { PROJECTS_ROOT: path.join(root, "projects"), STRUCTURED_AI_ROOT: path.join(root, "app"),
            CONSOLE_TERMINAL_ENABLED: "1", CONSOLE_TERMINAL_MAX_SESSIONS: "2",
            AGENT_CONSOLE_PASSWORD_REQUIRED: passwordRequired ? "true" : "false", AGENT_CONSOLE_PASSWORD: password,
            AGENT_CONSOLE_TOKENS: JSON.stringify({ [reader]: { allowedProjects: [one], permissions: ["project:read"] } }) });
    } });
    let call = client(app.base);
    if (passwordRequired) {
        const { cookie } = await client(app.base, {})("/auth/login", { method: "POST", input: { password } });
        assert.ok(cookie?.startsWith("structured_ai_console_password="));
        call = client(app.base, { cookie });
    }
    const roots = [];
    for (const [i, id] of [one, two].entries()) {
        const { body } = await call("/api/projects", { method: "POST", status: 201,
            input: { id, name: `Terminal audit project ${i}`, folder: `fixture-${i}`, createIfMissing: true, autoStart: false } });
        roots.push(body.project.rootPath);
    }
    const prior = (await call("/api/logs?source=audit")).body.entries;
    const after = Math.max(0, ...prior.map(row => row.id));
    const logs = async () => (await call(`/api/logs?source=audit&after=${after}`)).body.entries.filter(row => row.details?.tool?.startsWith("console_terminal_"))
        .sort((a, b) => a.id - b.id);
    return { call, pty, logs, roots, fail, base: app.base };
}

const key = row => [row.details.tool, row.details.project_id, row.details.outcome, row.details.actor];
const open = projectId => ({ method: "POST", status: 201, input: { projectId } });
const stop = { method: "DELETE" };

test("existing terminal gates and exact projects govern redacted open and stop audit", { timeout: 15_000 }, async t => {
    const { call, pty, logs, roots, fail, base } = await setup(t);
    const scoped = client(base, { authorization: `Bearer ${reader}` });
    const signedOut = client(base, {});
    for (const [user, status] of [[scoped, 403], [signedOut, 401]]) {
        await user("/api/terminal", { ...open(one), status });
        await user("/api/logs?source=audit", { status });
    }
    process.env.CONSOLE_TERMINAL_ENABLED = "0";
    await call("/api/terminal", { ...open(one), status: 403 });
    process.env.CONSOLE_TERMINAL_ENABLED = "1";
    await call("/api/terminal", { ...open("prj-no-fixture"), status: 404 });
    assert.deepEqual(await logs(), []);
    assert.deepEqual(pty.starts, []);
    fail.on = true;
    await call("/api/terminal", { ...open(two), status: 500 });
    fail.on = false;
    const first = (await call("/api/terminal", open(one))).body.session;
    const second = (await call("/api/terminal", open(two))).body.session;
    assert.deepEqual(pty.starts.map(item => path.resolve(item)), roots.map(item => path.resolve(item)));
    await call("/api/terminal", { ...open(two), status: 409 });
    assert.equal(pty.starts.length, 2);
    const firstPath = `/api/terminal/${first.id}`;
    const secondPath = `/api/terminal/${second.id}`;
    await scoped(secondPath, { ...stop, status: 403 });
    await call(firstPath + "/input", { method: "POST", input: { data: inputMarker } });
    await call(firstPath + "/resize", { method: "POST", input: { cols: 90, rows: 29 } });
    pty.adapters[0].emit(outputMarker);
    assert.deepEqual(pty.writes, [{ index: 0, text: inputMarker }]);
    assert.deepEqual(pty.stops, []);
    assert.equal((await logs()).length, 4, "input, resize and passive output add no audit records");
    await call(firstPath, stop);
    await waitFor(async () => !(await call("/api/terminal")).body.sessions.some(row => row.id === first.id), { label: "fake explicit stop settles", timeoutMs: 5000 });
    await call(firstPath, { ...stop, status: 404 });
    pty.adapters[1].exit(0);
    assert.equal((await logs()).length, 5, "a passive exit is not an explicit operator audit effect");
    await call(secondPath, stop);
    assert.deepEqual(pty.stops, [0], "clearing an exited entry does not signal another process");
    const audit = await logs();
    assert.deepEqual(audit.map(key), [
        ["console_terminal_open", two, "failed"], ["console_terminal_open", one, "accepted"],
        ["console_terminal_open", two, "accepted"], ["console_terminal_open", two, "refused"],
        ["console_terminal_stop", one, "requested"], ["console_terminal_stop", two, "cleared"]
    ].map(row => [...row, "Console admin credential"]));
    const serialized = JSON.stringify(audit);
    for (const marker of [first.id, second.id, token, reader, password, adapterError, inputMarker, outputMarker, ...roots]) assert.ok(!serialized.includes(marker));
    for (const row of audit) {
        assert.equal(row.details.risk, "high");
        assert.equal(row.project_id, row.details.project_id);
        assert.deepEqual(Object.keys(row.details).sort(), ["actor", "approval_mode", "outcome", "project_id", "risk", "rule", "tool"]);
    }
    const failures = (await call("/api/logs?source=server")).body.entries;
    assert.ok(failures.some(row => row.message === "Unexpected Terminal request failure."));
    assert.ok(!JSON.stringify(failures).includes(adapterError));
});

test("a password-authenticated audit uses only the credential class and keeps default workspace unassigned", { timeout: 12_000 }, async t => {
    const { call, logs } = await setup(t, true);
    const { body: { session } } = await call("/api/terminal", open());
    assert.equal(session.project_id, null);
    await call(`/api/terminal/${session.id}`, stop);
    const audit = await logs();
    assert.deepEqual(audit.map(key), [["console_terminal_open", null, "accepted", "Console password session"],
        ["console_terminal_stop", null, "requested", "Console password session"]]);
    assert.ok(!JSON.stringify(audit).includes(session.id));
});
