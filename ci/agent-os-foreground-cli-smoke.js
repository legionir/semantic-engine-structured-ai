"use strict";

// Manual OPS-703 foreground CLI test, not native service-manager or global
// bin-map evidence. Use only an approved isolated Linux/Windows target.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const net = require("node:net");
const path = require("node:path");
const { spawn, execFileSync } = require("node:child_process");
const { randomBytes } = require("node:crypto");
const { once } = require("node:events");
const { setTimeout: delay } = require("node:timers/promises");
const { waitFor } = require("../test/helpers/wait-for");
const { childEnvironment } = require("../bin/agent-os");

const repo = path.resolve(__dirname, "..");
const entry = path.join(repo, "bin", "agent-os.js");
const budget = 15_000;

async function freePort() {
    const socket = net.createServer();
    socket.listen(0, "127.0.0.1");
    await once(socket, "listening");
    const port = socket.address().port;
    await new Promise(resolve => socket.close(resolve));
    return port;
}

async function boot(root, config, token, port, operation) {
    const child = spawn(process.execPath, [entry, "start", "--config", config, "--port", String(port)],
        { cwd: root, windowsHide: true, env: { ...childEnvironment("none"), AGENT_CONSOLE_TOKEN: "synthetic ambient override must be ignored" }, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "", failure;
    child.on("error", error => { failure = error; });
    child.stdout.on("data", data => { stdout = (stdout + data).slice(-4096); });
    child.stderr.resume();
    const closed = new Promise(resolve => child.on("close", (code, signal) => resolve({ code, signal })));
    const base = `http://127.0.0.1:${port}`;
    try {
        await waitFor(() => {
            if (failure) throw failure;
            assert.equal(child.exitCode, null, "Preview foreground process stopped before readiness.");
            return stdout.includes(base);
        }, { label: "preview CLI starts the existing Core on the exact loopback port", timeoutMs: budget });
        const request = (route, options = {}) => fetch(base + route, {
            ...options, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, signal: AbortSignal.timeout(5000) });
        const health = await request("/api/health");
        assert.equal(health.status, 200);
        assert.equal(typeof (await health.json()).status, "string");
        await operation(request);
    } finally {
        child.kill(process.platform === "win32" ? "SIGKILL" : "SIGTERM");
        if (!await Promise.race([closed, delay(5000, null, { ref: false })])) {
            child.kill("SIGKILL");
            await Promise.race([closed, delay(1000, null, { ref: false })]);
            throw new Error("The dedicated foreground test process did not exit in time.");
        }
    }
}

async function main(expected) {
    assert.equal(process.argv.length, 3, "Pass the full candidate SHA only.");
    assert.ok(["linux", "win32"].includes(process.platform));
    assert.match(expected ?? "", /^[a-f0-9]{40}$/);
    const git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8", timeout: budget }).trim();
    assert.equal(git("rev-parse", "HEAD"), expected);
    assert.equal(git("status", "--porcelain", "--untracked-files=all"), "");
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "agent-os-cli caf\u00e9-")));
    try {
        const areas = Object.fromEntries(["catalog", "app", "data", "projects", "workspace"].map(name => [name, path.join(root, name)]));
        for (const folder of Object.values(areas)) fs.mkdirSync(folder, { mode: 0o700 });
        const token = randomBytes(32).toString("hex");
        const config = path.join(root, "reviewed synthetic.env");
        const contents = { AGENT_CONSOLE_TOKEN: token, AGENT_OS_ENABLE_NOTES: "1", AGENT_VERBOSE: "0", AGENT_BASE_URL: "http://127.0.0.1:9/v1",
            STRUCTURED_AI_ROOT: areas.app, STRUCTURED_AI_DATA_HOME: areas.data, PROJECTS_ROOT: areas.projects,
            WORKSPACE_ROOT: areas.workspace, AGENT_OS_DECLARATIVE_CATALOG: areas.catalog };
        fs.writeFileSync(config, Object.entries(contents).map(([key, value]) => `${key}=${value}`).join("\n") + "\n", { mode: 0o600, flag: "wx" });
        const note = "/api/agent-os/v1/notes";
        let saved;
        await boot(root, config, token, await freePort(), async request => {
            const response = await request(note, { method: "PUT", body: JSON.stringify({ revision: 0, text: "synthetic CLI preview state" }) });
            assert.equal(response.status, 200);
            saved = await response.json();
        });
        await boot(root, config, token, await freePort(), async request => {
            const response = await request(note);
            assert.equal(response.status, 200);
            assert.deepEqual(await response.json(), saved);
        });
    } finally { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 }); }
    assert.equal(git("rev-parse", "HEAD"), expected);
    assert.equal(git("status", "--porcelain", "--untracked-files=all"), "");
    return { schemaVersion: 1, testedSha: expected, platform: process.platform, node: process.version,
        passed: ["explicit-config-foreground-start", "loopback-core", "ambient-config-not-imported", "verified-state-after-second-boot"],
        notExercised: ["name-ownership", "global-package-name", "service-controller", "publication"] };
}

if (require.main === module) main(process.argv[2]).then(report => console.log(JSON.stringify(report, null, 2))).catch(() => {
    console.error("The foreground CLI test did not pass. No acceptance record was produced.");
    process.exitCode = 1;
});
