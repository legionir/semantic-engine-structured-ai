"use strict";

// SYS-502 / OPS-702 acceptance on a separately approved, disposable native
// Windows 11 guest only. No service, arbitrary command or supplied target.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const { execFileSync } = require("node:child_process");
const { createHash, randomBytes } = require("node:crypto");
const { waitFor } = require("../test/helpers/wait-for");
const { useTestModels } = require("../test/helpers/test-models");
const checks = require("./fixtures/agent-os-windows-terminal-contract");

const repo = fs.realpathSync(path.resolve(__dirname, ".."));
const sessions = "/api/terminal";
const local = "127.0.0.1";
const budget = 12_000;
let phase = "precheck";
const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");

function clean(expected) {
    const git = (...args) => execFileSync("git.exe", args, { cwd: repo, timeout: budget, encoding: "utf8", windowsHide: true }).trim();
    assert.equal(git("rev-parse", "HEAD"), expected);
    assert.equal(git("status", "--porcelain", "--untracked-files=all"), "", "Use a clean exact private checkout.");
}

function prepare() {
    const [expected, isolation, ...extra] = process.argv.slice(2);
    assert.ok(/^[a-f0-9]{40}(?![\s\S])/.test(expected ?? "") && isolation === "--guest-egress-disconnected" && !extra.length,
        "Pass the full SHA and --guest-egress-disconnected only after disconnecting guest external networking.");
    checks.checkWindows(process.platform, process.arch, process.version, os.release());
    clean(expected);
    const system = fs.realpathSync(process.env.SystemRoot);
    assert.ok(checks.local.test(system));
    const system32 = path.join(system, "System32");
    const shell = fs.realpathSync(path.join(system32, "WindowsPowerShell", "v1.0", "powershell.exe"));
    assert.ok(checks.local.test(shell) && fs.lstatSync(shell).isFile() && shell.toLowerCase().startsWith(system32.toLowerCase() + path.sep));
    const product = "[Console]::Write((Get-CimInstance Win32_OperatingSystem -ErrorAction Stop).ProductType)";
    const installedType = execFileSync(shell, [...checks.flags, "-NonInteractive", "-EncodedCommand", Buffer.from(product, "utf16le").toString("base64")],
        { cwd: system32, env: { SystemRoot: system, WINDIR: system, PATH: system32 }, windowsHide: true, timeout: budget, encoding: "utf8" }).trim();
    assert.equal(installedType, "1", "Use the approved Windows 11 client guest, not Windows Server.");
    const ptyRoot = path.join(repo, "node_modules", "node-pty");
    assert.equal(fs.realpathSync(ptyRoot), ptyRoot);
    assert.equal(require(path.join(ptyRoot, "package.json")).version, "1.1.0");
    for (const root of ["build/Release", "build/Debug", "lib/build/Release", "lib/build/Debug", "lib/prebuilds/win32-x64"]) {
        for (const name of Object.keys(checks.nativeDigests)) assert.equal(fs.existsSync(path.join(ptyRoot, root, name)), false, "Use the locked prebuild only.");
    }
    const native = path.join(ptyRoot, "prebuilds", "win32-x64");
    for (const name of Object.keys(checks.nativeDigests)) {
        const file = path.join(native, name), item = fs.lstatSync(file);
        assert.ok(item.isFile() && item.size < 1024 * 1024 && fs.realpathSync(file) === file);
        checks.checkDigest(name, sha256(fs.readFileSync(file)));
    }
    return { expected, system, system32, shell, ptyRoot, native };
}

function setup(area, config, admin, scoped) {
    const home = path.join(area, "fixture home"), workspace = path.join(area, "default workspace");
    const folders = [path.join(area, "Fixture Alpha café"), path.join(area, "Fixture Bravo 東京")];
    for (const dir of [home, workspace, ...folders]) fs.mkdirSync(dir);
    for (const key of Object.keys(process.env)) delete process.env[key];
    Object.assign(process.env, { SystemRoot: config.system, WINDIR: config.system, PATH: config.system32,
        COMSPEC: path.join(config.system32, "cmd.exe"), PATHEXT: ".COM;.EXE;.BAT;.CMD", HOME: home, USERPROFILE: home, APPDATA: home,
        LOCALAPPDATA: home, TEMP: area, TMP: area, WORKSPACE_ROOT: workspace, PROJECTS_ROOT: path.join(area, "projects"),
        STRUCTURED_AI_DATA_HOME: path.join(area, "data"), STRUCTURED_AI_ROOT: path.join(area, "core"),
        STRUCTURED_AI_TRUST_FILE: path.join(home, "fixture-trust.json"), AGENT_ENV_FILE: "none", AGENT_BASE_URL: "http://127.0.0.1:9/v1",
        AGENT_CONSOLE_TOKEN: "fixture-unexported-sentinel", AGENT_CONSOLE_PASSWORD_REQUIRED: "false", CONSOLE_TERMINAL_ENABLED: "true",
        CONSOLE_TERMINAL_MAX_SESSIONS: "2", AGENT_VERBOSE: "0", AGENT_PRINT_FINAL: "0", PROCESS_ORPHAN_SWEEP: "false", RUN_SNAPSHOTS: "false",
        AGENT_CONSOLE_TOKENS: JSON.stringify({ [scoped]: { allowedProjects: [], permissions: ["project:read"] } }) });
    useTestModels();
    const runtime = require("../agent/agent");
    const ids = folders.map((rootPath, index) => runtime.projects.registry().register({ name: `Native PTY fixture ${index}`, rootPath }).id);
    const { createServer } = require("../web/server");
    const nativePty = require(config.ptyRoot);
    const started = [];
    const ptyModule = { spawn(file, args, options) {
        assert.equal(file, config.shell);
        assert.deepEqual(args, []);
        assert.ok(folders.includes(options.cwd));
        assert.equal(Object.keys(options.env).some(key => key.toUpperCase() === "AGENT_CONSOLE_TOKEN"), false);
        const terminal = nativePty.spawn(config.shell, [...checks.flags], { ...options, useConpty: true, useConptyDll: false });
        started.push(terminal.pid);
        if (!Object.keys(require.cache).some(name => name.toLowerCase() === path.join(config.native, "conpty.node").toLowerCase())) {
            terminal.kill();
            throw new Error("The fixed ConPTY native module must have loaded.");
        }
        return terminal;
    } };
    return { folders, ids, started, server: createServer(runtime, { token: admin, apiRateLimit: 1000, terminal: {
        ptyModule, scriptPath: null, shell: config.shell, spawnImpl() { throw new Error("No pipe fallback is allowed in this fixture."); }
    } }) };
}

function processAlive(pid) {
    assert.ok(Number.isInteger(pid) && pid > 0);
    try { return process.kill(pid, 0); }
    catch (error) { if (error.code === "ESRCH") return false; throw error; }
}

function stream(base, admin, id) {
    let error, tail = "", transferred = 0;
    const events = [];
    const request = http.get(`${base}${sessions}/${id}/stream`, { headers: { authorization: `Bearer ${admin}` } }, response => {
        if (response.statusCode !== 200) { error = new Error("Fixture stream refused."); response.destroy(); return; }
        response.setEncoding("utf8");
        response.on("data", chunk => {
            transferred += Buffer.byteLength(chunk);
            if (transferred > checks.outputLimit) { error = new Error("Fixture stream exceeded its limit."); response.destroy(); return; }
            const parts = (tail + chunk).split("\n\n");
            tail = parts.pop();
            try {
                for (const part of parts) {
                    const value = part.split("\n").find(line => line.startsWith("data: "));
                    if (value) events.push(JSON.parse(value.slice(6)));
                }
            } catch (cause) { error = cause; response.destroy(); }
        });
    });
    request.on("error", cause => { if (!request.destroyed || !events.length) error = cause; });
    return { close: () => request.destroy(), ready: () => events[0]?.type === "snapshot", snapshot: () => events[0]?.data || "",
        text() { if (error) throw error; return events.filter(event => event.type === "output" || event.type === "snapshot").map(event => event.data).join(""); },
        exited: code => events.some(event => event.type === "exit" && event.code === code) };
}

async function run(config, area) {
    phase = "private setup";
    const [admin, scoped] = [randomBytes(32).toString("hex"), randomBytes(32).toString("hex")];
    const { folders, ids, started, server } = setup(area, config, admin, scoped);
    const wires = [];
    let closed = false;
    try {
        const { port } = await server.listen(0, local);
        const base = `http://${local}:${port}`;
        const call = async (method, route, body, actor = admin) => {
            const response = await fetch(base + route, { method, signal: AbortSignal.timeout(budget),
                headers: { ...(actor ? { authorization: `Bearer ${actor}` } : {}), ...(body ? { "content-type": "application/json" } : {}) },
                body: body ? JSON.stringify(body) : undefined });
            return { status: response.status, body: await response.json() };
        };
        const wait = (check, label) => waitFor(check, { label, timeoutMs: budget, intervalMs: 60 });
        const listing = async projectId => {
            const response = await call("GET", `${sessions}?${new URLSearchParams({ projectId })}`);
            assert.equal(response.status, 200);
            assert.equal(response.body.mode, "pty");
            assert.equal(response.body.project_id, projectId);
            return response.body;
        };
        const open = async (index, cols, rows) => {
            const answer = await call("POST", sessions, { projectId: ids[index], cols, rows });
            assert.equal(answer.status, 201);
            const item = answer.body.session;
            assert.equal(item.mode, "pty");
            assert.equal(item.project_id, ids[index]);
            assert.ok(processAlive(item.pid) && started.includes(item.pid));
            const wire = stream(base, admin, item.id);
            wires.push(wire);
            await wait(wire.ready, "initial ConPTY stream");
            await input(item.id, checks.noLineEditor);
            return { item, wire, folder: folders[index], cols, rows };
        };
        const input = async (id, data) => assert.equal((await call("POST", `${sessions}/${id}/input`, { data })).status, 200);
        const sized = async ({ item, wire, folder, cols, rows }) => {
            let last = 0;
            await wait(async () => {
                if (checks.matchedSize(wire.text(), { folder, pid: item.pid, cols, rows })) return true;
                if (Date.now() - last >= 650) { last = Date.now(); await input(item.id, checks.inspect); }
                return false;
            }, "real Unicode project CWD, ConPTY size and credential exclusion");
        };
        phase = "authorization and exact listing";
        assert.equal((await call("POST", sessions, { projectId: ids[0] }, null)).status, 401);
        assert.equal((await call("POST", sessions, { projectId: ids[0] }, scoped)).status, 403);
        assert.equal((await listing(ids[0])).sessions.length, 0);
        phase = "native launch and scope";
        const alpha = await open(0, 78, 24), beta = await open(1, 96, 33);
        assert.notEqual(alpha.item.pid, beta.item.pid);
        assert.equal((await call("POST", sessions, { projectId: ids[0] })).status, 409);
        assert.deepEqual((await listing(ids[0])).sessions.map(row => row.id), [alpha.item.id]);
        assert.equal((await listing(ids[0])).capacityReached, true);
        phase = "ConPTY size and credential check";
        await Promise.all([sized(alpha), sized(beta)]);
        const resized = await call("POST", `${sessions}/${alpha.item.id}/resize`, { cols: 110, rows: 38 });
        assert.deepEqual(resized, { status: 200, body: { cols: 110, rows: 38, applied: true } });
        await sized({ ...alpha, cols: 110, rows: 38 });
        phase = "detach and replay";
        alpha.wire.close();
        await wait(async () => (await listing(ids[0])).sessions[0]?.attached === 0 && processAlive(alpha.item.pid), "detach without exit");
        const again = stream(base, admin, alpha.item.id);
        wires.push(again);
        await wait(() => checks.matchedSize(again.snapshot(), { folder: alpha.folder, pid: alpha.item.pid, cols: 110, rows: 38 }), "reattach replays ConPTY output");
        await input(beta.item.id, checks.mark);
        await wait(() => checks.cleanLines(beta.wire.text()).includes("FIXTURE_SECOND_LIVE"), "sibling remains live");
        phase = "ordinary exit and explicit Stop";
        await input(alpha.item.id, checks.done);
        await wait(() => again.exited(42) && !processAlive(alpha.item.pid), "normal exit code and ended fixture shell");
        assert.equal((await call("POST", `${sessions}/${alpha.item.id}/input`, { data: checks.mark })).status, 409);
        assert.equal((await call("DELETE", `${sessions}/${beta.item.id}`)).status, 200);
        await wait(async () => !(await listing(ids[1])).sessions.length && !processAlive(beta.item.pid), "explicit Stop ends the owned ConPTY fixture");
        phase = "Core shutdown";
        const final = await open(1, 88, 26);
        await sized(final);
        for (const wire of wires) wire.close();
        await server.close();
        closed = true;
        await wait(() => started.every(pid => !processAlive(pid)), "Core shutdown ends its remaining fixture terminal");
    } finally {
        for (const wire of wires) wire.close();
        if (!closed) await server.close();
        await waitFor(() => started.every(pid => !processAlive(pid)), { label: "only owned fixture terminals stopped", timeoutMs: budget });
    }
}

async function main() {
    const config = prepare();
    const area = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "agent-os-windows-conpty-")));
    assert.ok(checks.local.test(area));
    const saved = { ...process.env };
    try { await run(config, area); }
    finally {
        for (const key of Object.keys(process.env)) delete process.env[key];
        Object.assign(process.env, saved);
        fs.rmSync(area, { recursive: true, force: true, maxRetries: 2 });
    }
    clean(config.expected);
    console.log(JSON.stringify({ schemaVersion: 1, testedSha: config.expected, os: process.platform, arch: process.arch, build: os.release(),
        node: process.version, mode: "conpty", nativeDigests: checks.nativeDigests, nodePty: "1.1.0", network: "guest-egress-disconnected-operator-attested",
        checks: ["admin and exact project gate", "two concurrent real Unicode roots", "shared cap", "native initial and resized ConPTY",
            "credential omitted", "SSE detach and replay", "ordinary exit", "explicit Stop", "owned fixture shell closed by Core"],
        excluded: ["ordinary auto profile startup", "default shell selection", "managed service or reboot", "native App isolation", "arbitrary commands", "production release"] }, null, 2));
}

main().catch(error => {
    // Do not echo a host path, environment value, shell input or raw output.
    const code = /^[A-Z][A-Z0-9_]{1,59}$/.test(error.code || "") ? error.code : "CHECK_FAILED";
    console.error(`Native Windows ConPTY fixture stopped in ${phase} (${code}). No report issued.`);
    process.exitCode = 1;
});
