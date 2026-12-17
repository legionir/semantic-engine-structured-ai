"use strict";

const assert = require("assert/strict");
const fs = require("fs");
const net = require("net");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");
const { once } = require("events");
const { waitFor } = require("../helpers/wait-for");
const { register } = require("../../agent/os/Catalog");
const card = require("../../docs/agent-os/example-card.json");
const cli = path.resolve(__dirname, "../../bin/agent.js");
const token = "agent-os-local-headless-test-fixture";

async function freePort() {
    const server = net.createServer();
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const { port } = server.address();
    await new Promise(resolve => server.close(resolve));
    return port;
}

async function main() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agent os headless café-"));
    const store = path.join(root, "catalog");
    const workspace = path.join(root, "workspace");
    fs.mkdirSync(workspace);
    try {
        register(store, card, { actor: "fixture", correlationId: "headless-test" });
        for (const attempt of [1, 2]) {
            const port = await freePort();
            const base = `http://127.0.0.1:${port}`;
            const env = {
                AGENT_ENV_FILE: "none", WORKSPACE_ROOT: workspace, HOME: root,
                AGENT_BASE_URL: "http://127.0.0.1:9/v1", AGENT_CONSOLE_TOKEN: token,
                STRUCTURED_AI_ROOT: path.join(root, "app"), STRUCTURED_AI_DATA_HOME: path.join(root, "data"),
                AGENT_OS_DECLARATIVE_CATALOG: store, AGENT_VERBOSE: "0"
            };
            for (const key of ["PATH", "SystemRoot", "WINDIR", "COMSPEC", "TMP", "TEMP"]) if (process.env[key]) env[key] = process.env[key];
            const proc = spawn(process.execPath, [cli, "--serve", String(port), "--host", "127.0.0.1"], {
                cwd: workspace, env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true
            });
            let output = "";
            proc.stdout.on("data", part => { output = (output + part).slice(-1500); });
            proc.stderr.on("data", part => { output = (output + part).slice(-1500); });
            const closed = once(proc, "close");
            try {
                await waitFor(async () => {
                    assert.equal(proc.exitCode, null, output);
                    return output.includes(base);
                }, { label: `headless console start #${attempt}`, timeoutMs: 10_000 });
                const headers = { authorization: `Bearer ${token}` };
                const health = await fetch(`${base}/api/health`, { headers, signal: AbortSignal.timeout(5000) });
                assert.equal(health.status, 200);
                assert.equal(typeof (await health.json()).status, "string");
                const cards = await fetch(`${base}/api/agent-os/v1/cards`, { headers, signal: AbortSignal.timeout(5000) });
                assert.equal(cards.status, 200);
                assert.equal((await cards.json()).cards[0].id, card.id);
                const desktop = await fetch(`${base}/desktop.html`, { signal: AbortSignal.timeout(5000) });
                assert.equal(desktop.status, 200);
                assert.match(await desktop.text(), /Agent OS Desktop/);
            } finally {
                proc.kill();
                const guard = setTimeout(() => proc.kill("SIGKILL"), 5000);
                try { await closed; } finally { clearTimeout(guard); }
            }
        }
        console.log("1/1 passed");
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
