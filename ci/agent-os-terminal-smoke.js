"use strict";

// Manual Linux fixture: only local synthetic workspaces and fixed harmless
// shell input. No arbitrary endpoint, credentials, command or project path.
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { randomBytes } = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const { createRequire } = require("node:module");
const os = require("node:os");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { waitFor } = require("../test/helpers/wait-for");
const { useTestModels } = require("../test/helpers/test-models");

const root = path.resolve(__dirname, "..");
const host = "127.0.0.1";
const sessions = "/api/terminal";
const authSentinel = "synthetic-console-unexported-sentinel";
const inspectShell = "printf '\\nFIXTURE_CWD=%s\\nFIXTURE_SIZE=%s\\nFIXTURE_SHELL=%s\\nFIXTURE_AUTH=%s\\n' \"$PWD\" \"$(/usr/bin/stty size)\" \"$$\" \"${AGENT_CONSOLE_TOKEN-unset}\"\n";
const inspectSize = "printf '\\nFIXTURE_RESIZE=%s\\n' \"$(/usr/bin/stty size)\"\n";
const mark = "printf '\\nFIXTURE_LIVE_SECOND=yes\\n'\n";
const done = "exit 42\n";

function checkout() {
    const [sha, mode, supplied, ...extra] = process.argv.slice(2);
    assert.ok(!extra.length && /^[a-f0-9]{40}$/.test(sha ?? "") && ["pty", "script"].includes(mode),
        "Pass the full expected checkout SHA, exactly pty or script, and optionally an already audited private distribution.");
    assert.equal(process.platform, "linux", "Run on a disposable Linux runner.");
    assert.equal(process.versions.node.split(".")[0], "22", "Run with Node 22.");
    const interfaces = Object.values(os.networkInterfaces()).flat();
    assert.ok(interfaces.length && interfaces.every(item => item.internal) && interfaces.some(item => item.address === host),
        "Use the repository's loopback-only test namespace.");
    const git = (...args) => execFileSync("git", args, { cwd: root, timeout: 5000, encoding: "utf8" }).trim();
    assert.equal(git("rev-parse", "HEAD"), sha, "Wrong checkout SHA.");
    assert.equal(git("status", "--porcelain", "--untracked-files=all"), "", "Run from a clean checkout.");
    const distribution = supplied ? fs.realpathSync(supplied) : fs.realpathSync(root);
    assert.ok(!supplied || distribution !== fs.realpathSync(root), "Use a separate audited distribution path, not the checkout.");
    return { sha, mode, distribution, supplied: Boolean(supplied) };
}

function setup(area, admin, scoped, distribution) {
    for (const key of Object.keys(process.env)) delete process.env[key];
    const home = path.join(area, "empty home café");
    const workspace = path.join(area, "default workspace");
    const alpha = path.join(area, "Project Alpha café");
    const bravo = path.join(area, "Project Bravo 東京");
    for (const name of [home, workspace, alpha, bravo]) fs.mkdirSync(name, { mode: 0o700 });
    fs.writeFileSync(path.join(home, ".bashrc"), "unset PROMPT_COMMAND\nPS1='fixture> '\n", { mode: 0o600 });
    Object.assign(process.env, {
        PATH: "/usr/bin:/bin", LANG: "C.UTF-8", LC_ALL: "C.UTF-8", TZ: "UTC", SHELL: "/bin/bash", HOME: home,
        TMPDIR: area, WORKSPACE_ROOT: workspace, PROJECTS_ROOT: path.join(area, "registry"),
        STRUCTURED_AI_ROOT: path.join(area, "core"), STRUCTURED_AI_DATA_HOME: path.join(area, "data"),
        STRUCTURED_AI_TRUST_FILE: path.join(home, "trusted-workspaces.json"), AGENT_ENV_FILE: "none", AGENT_VERBOSE: "0",
        AGENT_PRINT_FINAL: "0", AGENT_BASE_URL: "http://127.0.0.1:9/v1", AGENT_CONSOLE_TOKEN: authSentinel,
        AGENT_CONSOLE_TOKENS: JSON.stringify({ [scoped]: { allowedProjects: [], permissions: ["project:read"] } }),
        CONSOLE_TERMINAL_ENABLED: "true", CONSOLE_TERMINAL_MAX_SESSIONS: "2", AGENT_CONSOLE_PASSWORD_REQUIRED: "false",
        PROCESS_ORPHAN_SWEEP: "false", RUN_SNAPSHOTS: "false"
    });
    useTestModels();
    const inside = name => {
        const file = fs.realpathSync(name);
        assert.ok(file.startsWith(distribution + path.sep), "Runtime fixture module must come from the selected distribution.");
        return file;
    };
    const load = relative => require(inside(path.join(distribution, relative)));
    const runtime = load("agent/agent.js");
    const registry = runtime.projects.registry();
    const ids = [registry.register({ name: "Fixture Alpha", rootPath: alpha }).id,
        registry.register({ name: "Fixture Bravo", rootPath: bravo }).id];
    const { createServer } = load("web/server.js");
    const runtimeRequire = createRequire(inside(path.join(distribution, "package.json")));
    const available = selected => selected === "pty" ? require(inside(runtimeRequire.resolve("node-pty"))) : null;
    return { ids, alpha, bravo, serverFor: mode => createServer(runtime, { token: admin, apiRateLimit: 1000,
        terminal: { shell: "/bin/bash", ptyModule: available(mode), scriptPath: mode === "script" ? "/usr/bin/script" : null } }) };
}

function attach(base, token, id) {
    const events = [];
    let error;
    const req = http.get(`${base}${sessions}/${id}/stream`, { headers: { authorization: `Bearer ${token}` } }, res => {
        if (res.statusCode !== 200 || !res.headers["content-type"]?.startsWith("text/event-stream")) {
            error = new Error("Unexpected fixture SSE status.");
            res.destroy();
            return;
        }
        res.setEncoding("utf8");
        let pending = "", bytes = 0;
        res.on("data", chunk => {
            bytes += Buffer.byteLength(chunk);
            if (bytes > 64 * 1024) { error = new Error("Unexpected fixture output volume."); res.destroy(); return; }
            pending += chunk;
            const parts = pending.split("\n\n");
            pending = parts.pop();
            try {
                for (const message of parts) {
                    const body = message.split("\n").find(line => line.startsWith("data: "));
                    if (body) events.push(JSON.parse(body.slice(6)));
                }
            } catch (cause) { error = cause; res.destroy(); }
        });
    });
    req.on("error", cause => { if (!req.destroyed || !events.length) error = cause; });
    return { close: () => req.destroy(), async until(fn, label, timeoutMs = 6000) {
        let result;
        await waitFor(() => {
            if (error) throw error;
            result = fn(events);
            return Boolean(result);
        }, { label, timeoutMs, intervalMs: 20 });
        return result;
    } };
}

function procAlive(pid) {
    assert.ok(Number.isInteger(pid) && pid > 1, "Expected a fixture process ID.");
    try {
        const state = fs.readFileSync(`/proc/${pid}/stat`, "utf8").split(") ").at(-1).split(" ")[0];
        return !["Z", "X"].includes(state);
    } catch (error) { if (error.code === "ENOENT") return false; throw error; }
}

const bytes = events => events.filter(event => event.type === "snapshot" || event.type === "output").map(event => event.data).join("");
const exactLine = (text, line) => text.split(/\r?\n/).includes(line);

async function run(mode, area, distribution) {
    const admin = randomBytes(32).toString("hex"), scoped = randomBytes(32).toString("hex");
    const { ids, alpha, bravo, serverFor } = setup(area, admin, scoped, distribution);
    const server = serverFor(mode);
    const streams = [];
    let closed = false;
    try {
        const address = await server.listen(0, host);
        const base = `http://${host}:${address.port}`;
        const call = async (method, resource, body, identity = admin) => {
            const response = await fetch(base + resource, { method, signal: AbortSignal.timeout(6000),
                headers: { ...(identity ? { authorization: `Bearer ${identity}` } : {}), ...(body ? { "content-type": "application/json" } : {}) },
                body: body ? JSON.stringify(body) : undefined });
            return { status: response.status, body: await response.json() };
        };
        const listing = async () => {
            const found = await call("GET", sessions);
            assert.equal(found.status, 200);
            assert.equal(found.body.mode, mode, "Never substitute another terminal mode.");
            return found.body;
        };
        const open = async (id, cols, rows) => {
            const response = await call("POST", sessions, { projectId: id, cols, rows });
            assert.equal(response.status, 201);
            const item = response.body.session;
            assert.equal(item.project_id, id);
            assert.equal(item.mode, mode);
            assert.ok(procAlive(item.pid));
            return item;
        };
        const input = async (id, data) => assert.equal((await call("POST", `${sessions}/${id}/input`, { data })).status, 200);
        const stream = async id => {
            const wire = attach(base, admin, id);
            streams.push(wire);
            await wire.until(items => items[0]?.type === "snapshot", "fixture initial SSE snapshot");
            return wire;
        };
        const shell = async (wire, session, cwd, size) => {
            await input(session.id, inspectShell);
            const check = await wire.until(items => {
                const text = bytes(items);
                if (!exactLine(text, `FIXTURE_CWD=${cwd}`) || !exactLine(text, `FIXTURE_SIZE=${size}`) || !exactLine(text, "FIXTURE_AUTH=unset")) return null;
                return text.match(/^FIXTURE_SHELL=([1-9][0-9]+)\r?$/m)?.[1];
            }, "real shell cwd, kernel tty size and credential exclusion");
            assert.ok(procAlive(Number(check)));
            if (mode === "pty") assert.equal(Number(check), session.pid);
            return Number(check);
        };

        assert.equal((await call("POST", sessions, { projectId: ids[0] }, null)).status, 401);
        assert.equal((await call("POST", sessions, { projectId: ids[0] }, scoped)).status, 403);
        const empty = await listing();
        assert.deepEqual(empty.sessions, []);
        assert.equal(empty.max_sessions, 2);
        const a = await open(ids[0], 78, 24), b = await open(ids[1], 96, 33);
        assert.notEqual(a.id, b.id);
        assert.notEqual(a.pid, b.pid);
        assert.equal(a.cwd, alpha);
        assert.equal(b.cwd, bravo);
        assert.equal((await call("POST", sessions, { projectId: ids[0] })).status, 409);
        const streamA = await stream(a.id), streamB = await stream(b.id);
        const [pidA, pidB] = await Promise.all([shell(streamA, a, alpha, "24 78"), shell(streamB, b, bravo, "33 96")]);
        assert.notEqual(pidA, pidB);
        const resize = await call("POST", `${sessions}/${a.id}/resize`, { cols: 111, rows: 42 });
        assert.deepEqual(resize, { status: 200, body: { cols: 111, rows: 42, applied: true } });
        const began = Date.now();
        let realResize = false;
        while (!realResize && Date.now() - began < 4000) {
            await input(a.id, inspectSize);
            try { realResize = await streamA.until(items => exactLine(bytes(items), "FIXTURE_RESIZE=42 111"), "resized kernel PTY", 400); }
            catch (error) { if (!error.message.startsWith("timed out")) throw error; }
            if (!realResize) await delay(30);
        }
        assert.ok(realResize, "Displayed size must agree with the kernel PTY.");
        streamA.close();
        await waitFor(async () => (await listing()).sessions.find(item => item.id === a.id)?.attached === 0,
            { label: "detach the SSE stream while leaving its shell alive" });
        assert.ok(procAlive(pidA));
        const reattached = await stream(a.id);
        await reattached.until(items => exactLine(items[0]?.data || "", "FIXTURE_RESIZE=42 111"), "reattach snapshot replays real output");
        await input(b.id, mark);
        await streamB.until(items => exactLine(bytes(items), "FIXTURE_LIVE_SECOND=yes"), "sibling shell remains live after detaching the first");
        await input(a.id, done);
        await reattached.until(items => items.find(event => event.type === "exit" && event.code === 42), "ordinary shell exit with its actual code");
        assert.equal((await call("POST", `${sessions}/${a.id}/input`, { data: mark })).status, 409);
        assert.equal((await call("DELETE", `${sessions}/${b.id}`)).status, 200);
        await waitFor(async () => !(await listing()).sessions.some(item => item.id === b.id) && !procAlive(pidB),
            { label: "explicit stop removes the session and ends its shell", timeoutMs: 6000 });
        const c = await open(ids[1], 88, 27), streamC = await stream(c.id);
        const pidC = await shell(streamC, c, bravo, "27 88");
        for (const wire of streams) wire.close();
        await server.close();
        closed = true;
        await waitFor(() => !procAlive(pidC) && !procAlive(c.pid), { label: "Core shutdown ends its remaining terminal", timeoutMs: 6000 });
    } finally {
        for (const wire of streams) wire.close();
        if (!closed) await server.close();
    }
}

(async () => {
    const { sha, mode, distribution, supplied } = checkout();
    const fixture = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "agent-os-terminal-smoke-")));
    try { await run(mode, fixture, distribution); }
    finally { fs.rmSync(fixture, { recursive: true, force: true }); }
    console.log(JSON.stringify({ schemaVersion: 1, testedSha: sha, mode, runtime: supplied ? "supplied-private-distribution" : "checkout", os: process.platform, arch: process.arch, node: process.version,
        checks: ["admin gate", "exact two project CWDs", "concurrent real shells and cap", "credential exclusion", "kernel resize", "SSE detach and replay", "normal exit", "explicit stop", "Core shutdown"],
        scope: "Loopback only. No browser, Windows, production service, executable-app or sandbox claim." }, null, 2));
})().catch(error => { console.error(error.message); process.exitCode = 1; });
