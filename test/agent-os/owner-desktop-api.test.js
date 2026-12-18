"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const net = require("node:net");
const { once } = require("node:events");
const { spawn } = require("node:child_process");
const { waitFor } = require("../helpers/wait-for");
const { exportLayout, restoreLayout } = require("../../agent/os/OwnerLayoutBackup");
const master = "test-owner-desktop-master";
const scoped = "test-owner-desktop-scoped";
const password = "owner-desktop-fixture-test-password";
const cli = path.resolve(__dirname, "../../bin/agent.js");
const target = "/api/agent-os/v1/owner-desktop";

async function freePort() {
    const reservation = net.createServer().listen(0, "127.0.0.1");
    await once(reservation, "listening");
    const port = reservation.address().port;
    await new Promise(resolve => reservation.close(resolve));
    return port;
}

async function attempt(root, enabled, run, passwordMode = true, dataHome = path.join(root, "data")) {
    const port = await freePort();
    const base = `http://127.0.0.1:${port}`;
    const workspace = path.join(root, "workspace");
    const env = {
        AGENT_ENV_FILE: "none", WORKSPACE_ROOT: workspace, HOME: root, AGENT_VERBOSE: "0",
        AGENT_BASE_URL: "http://127.0.0.1:9/v1", AGENT_CONSOLE_TOKEN: master,
        AGENT_CONSOLE_TOKENS: JSON.stringify({ [scoped]: { allowedProjects: ["*"], permissions: ["project:read", "project:write"] } }),
        STRUCTURED_AI_ROOT: path.join(root, "app"), STRUCTURED_AI_DATA_HOME: dataHome, PROJECTS_ROOT: path.join(root, "projects"),
        AGENT_CONSOLE_PASSWORD_REQUIRED: String(passwordMode), AGENT_CONSOLE_PASSWORD: password, AGENT_OS_ENABLE_OWNER_DESKTOP: enabled ? "1" : "0"
    };
    for (const key of ["PATH", "SystemRoot", "WINDIR", "COMSPEC", "TMP", "TEMP"]) if (process.env[key]) env[key] = process.env[key];
    const child = spawn(process.execPath, [cli, "--serve", String(port), "--host", "127.0.0.1"], { cwd: workspace, env, stdio: ["ignore", "pipe", "pipe"] });
    let log = "";
    child.stdout.on("data", part => { log = (log + part).slice(-1000); });
    child.stderr.on("data", part => { log = (log + part).slice(-1000); });
    const closed = once(child, "close");
    try {
        await waitFor(() => {
            assert.equal(child.exitCode, null, log);
            return log.includes(base);
        }, { label: "owner test server listening", timeoutMs: 10000 });
        const login = async () => {
            const result = await fetch(`${base}/auth/login`, { method: "POST", headers: { origin: base, "content-type": "application/json" }, body: JSON.stringify(passwordMode ? { password } : { token: master }) });
            assert.equal(result.status, 200);
            const cookie = result.headers.get("set-cookie").split(";")[0];
            assert.match(cookie, passwordMode ? /^structured_ai_console_password=/ : /^structured_ai_console=/);
            return cookie;
        };
        await run(base, login);
    } finally {
        child.kill();
        const timer = setTimeout(() => child.kill("SIGKILL"), 5000);
        try { await closed; } finally { clearTimeout(timer); }
    }
}

async function main() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agent-os-owner-api-"));
    const stateFile = path.join(root, "data", "agent-os-owner", "desktop.json");
    const projectId = "prj-test-owner";
    const id = `resource:project-activity:${projectId}`;
    const layout = { spaces: ["space-1", "space-2", "space-3"], selected: "space-2", windows: [{ id, space: "space-2", bounds: { x: 26, y: 34, w: 420, h: 390 },
        maximized: false, minimized: false }, { id: "built-in:console", space: "space-3", bounds: { x: 30, y: 48, w: 330, h: 260 },
        maximized: true, minimized: true }], pins: ["built-in:welcome", id] };
    fs.mkdirSync(path.join(root, "workspace"));
    let firstCookie;
    try {
        await attempt(root, true, async (base, login) => {
            const cookie = await login();
            assert.equal((await fetch(base + target, { headers: { cookie } })).status, 403);
            assert.equal(fs.existsSync(stateFile), false);
        }, false);
        await attempt(root, false, async (base, login) => {
            const cookie = await login();
            assert.equal((await fetch(base + target, { headers: { cookie } })).status, 404);
            assert.equal(fs.existsSync(stateFile), false);
        });
        await attempt(root, true, async (base, login) => {
            const get = headers => fetch(base + target, { headers });
            assert.equal((await get()).status, 401);
            for (const token of [master, scoped]) assert.equal((await get({ authorization: `Bearer ${token}` })).status, 403);
            assert.equal((await fetch(`${base}/api/health`, { headers: { authorization: `Bearer ${master}` } })).status, 200);
            firstCookie = await login();
            const secondCookie = await login();
            const initial = await get({ cookie: firstCookie });
            assert.equal(initial.status, 200);
            assert.equal(initial.headers.get("cache-control"), "no-store");
            assert.deepEqual(await initial.json(), { schemaVersion: 1, revision: 0, updatedAt: null, layout: null, restoreOnSignIn: false, targets: { projects: [], cards: [] } });
            assert.equal(fs.existsSync(stateFile), false);
            assert.equal((await fetch(`${base}/api/projects`, { method: "POST", headers: { origin: base, cookie: firstCookie, "content-type": "application/json" },
                body: JSON.stringify({ id: projectId, name: "Private fixture", folder: "sample", createIfMissing: true, autoStart: false }) })).status, 201);
            const put = (cookie, input, addition = {}) => fetch(base + target, { method: "PUT", headers: { origin: base, ...(cookie ? { cookie } : {}), "content-type": "application/json", ...addition }, body: JSON.stringify({ restoreOnSignIn: false, ...input }) });
            const submission = { revision: 0, layout, restoreOnSignIn: true };
            assert.equal((await put(undefined, submission)).status, 401);
            for (const token of [master, scoped]) {
                const forbidden = await put(undefined, submission, { authorization: `Bearer ${token}` });
                assert.equal(forbidden.status, 403);
                assert.equal((await forbidden.json()).code, "OS_OWNER_DESKTOP_FORBIDDEN");
            }
            const wrongType = await put(firstCookie, submission, { "content-type": "text/plain" });
            assert.equal(wrongType.status, 415);
            assert.equal((await wrongType.json()).code, "OS_OWNER_DESKTOP_UNSUPPORTED_MEDIA");
            const withDraft = await put(firstCookie, { revision: 0, layout: { ...layout, draft: "fixture text" } });
            assert.equal(withDraft.status, 400);
            assert.equal((await withDraft.json()).code, "OS_OWNER_DESKTOP_INVALID");
            const oversized = await put(firstCookie, { ...submission, invalid: "x".repeat(17_000) });
            assert.equal(oversized.status, 413);
            assert.equal((await oversized.json()).code, "OS_OWNER_DESKTOP_TOO_LARGE");
            for (const target of ["built-in:notes", `resource:other:${projectId}`, `resource:project-activity:../${projectId}`,
                `resource:project-activity:${projectId}?tab=other`, "https://example.invalid"]) {
                assert.equal((await put(firstCookie, { revision: 0, layout: { ...layout, pins: [target] } })).status, 400);
            }
            assert.equal((await put(firstCookie, { revision: 0, layout }, { origin: "http://example.invalid" })).status, 403);
            assert.equal(fs.existsSync(stateFile), false);
            const saved = await put(firstCookie, submission);
            assert.equal(saved.status, 200);
            const snapshot = await saved.json();
            assert.equal(snapshot.schemaVersion, 1);
            assert.equal(snapshot.revision, 1);
            assert.equal(snapshot.restoreOnSignIn, true);
            assert.deepEqual(snapshot.layout, layout);
            const scopedLayout = await get({ authorization: `Bearer ${scoped}` });
            assert.equal(scopedLayout.status, 403);
            assert.equal((await scopedLayout.text()).includes(projectId), false);
            const bytes = fs.readFileSync(stateFile);
            const duplicate = await put(firstCookie, submission);
            assert.equal(duplicate.status, 409);
            assert.equal((await duplicate.json()).code, "OS_OWNER_DESKTOP_CONFLICT");
            assert.equal((await put(secondCookie, { revision: 0, layout: { ...layout, pins: [] } })).status, 409);
            assert.deepEqual(await (await put(secondCookie, { revision: 1, layout, restoreOnSignIn: true })).json(), snapshot);
            assert.deepEqual((await (await get({ cookie: secondCookie })).json()).targets.projects, [{ id: projectId, name: "Private fixture" }]);
            assert.deepEqual(fs.readFileSync(stateFile), bytes);
        });
        assert.ok(fs.existsSync(stateFile));
        const archive = path.join(root, "owner.agent-os-owner-backup.json");
        exportLayout(path.dirname(path.dirname(stateFile)), archive);
        const { dataHome } = restoreLayout(root, archive);
        const freshRoot = fs.mkdtempSync(path.join(root, "fresh-installation-"));
        fs.mkdirSync(path.join(freshRoot, "workspace"));
        await attempt(freshRoot, true, async (base, login) => {
            const get = headers => fetch(base + target, { headers });
            assert.equal((await get({ cookie: firstCookie })).status, 401);
            for (const token of [master, scoped]) assert.equal((await get({ authorization: `Bearer ${token}` })).status, 403);
            const response = await get({ cookie: await login() });
            assert.equal(response.status, 200);
            const restored = await response.json();
            assert.equal(restored.revision, 1);
            assert.equal(restored.restoreOnSignIn, true);
            assert.deepEqual(restored.layout, layout);
            assert.deepEqual(restored.targets, { projects: [], cards: [] }, "restoring layout grants no project or package access");
        }, true, dataHome);
        if (process.platform !== "win32") assert.equal(fs.statSync(stateFile).mode & 0o077, 0);
        await attempt(root, true, async (base, login) => {
            assert.equal((await fetch(base + target, { headers: { cookie: firstCookie } })).status, 401);
            const cookie = await login();
            const saved = await (await fetch(base + target, { headers: { cookie } })).json();
            assert.equal(saved.revision, 1);
            assert.equal(saved.restoreOnSignIn, true);
            assert.deepEqual(saved.layout, layout);
            assert.equal((await fetch(`${base}/api/projects/${projectId}`, { method: "DELETE", headers: { origin: base, cookie } })).status, 200);
            const after = await (await fetch(base + target, { headers: { cookie } })).json();
            assert.deepEqual(after.layout, layout);
            assert.deepEqual(after.targets.projects, []);
            fs.writeFileSync(stateFile, "invalid private fixture layout");
            assert.equal((await fetch(base + target, { headers: { cookie } })).status, 503);
        });
        console.log("1/1 passed");
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
