"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { fork } = require("node:child_process");
const { once } = require("node:events");
const { performance } = require("node:perf_hooks");
const token = "local-benchmark-core-fixture-token";
const elapsed = since => performance.now() - since;

function bootCore(root, store) {
    const home = path.join(root, "fixture-home");
    const workspace = path.join(root, "workspace");
    fs.mkdirSync(home);
    fs.mkdirSync(workspace);
    const env = {
        HOME: home, WORKSPACE_ROOT: workspace, STRUCTURED_AI_ROOT: path.join(root, "app"),
        STRUCTURED_AI_DATA_HOME: path.join(root, "data"), PROJECTS_ROOT: path.join(root, "projects"),
        AGENT_OS_DECLARATIVE_CATALOG: store, AGENT_ENV_FILE: "none", AGENT_VERBOSE: "0",
        AGENT_BASE_URL: "http://127.0.0.1:9/v1", AGENT_CONSOLE_TOKEN: token
    };
    for (const key of ["PATH", "SystemRoot", "WINDIR", "COMSPEC", "TMP", "TEMP"]) if (process.env[key]) env[key] = process.env[key];
    const child = fork(path.join(__dirname, "agent-os-benchmark-core.js"), [], {
        cwd: workspace, env, execArgv: [], stdio: ["ignore", "ignore", "inherit", "ipc"]
    });
    const exit = once(child, "exit");
    const message = async (command, timeoutMs) => {
        const receiving = once(child, "message", { signal: AbortSignal.timeout(timeoutMs) }).then(([value]) => value);
        const competing = [receiving, exit.then(([code, signal]) => { throw new Error(`Core fixture stopped early: ${code}/${signal}`); })];
        if (command) competing.push(new Promise((_, reject) => child.send(command, error => { if (error) reject(error); })));
        return Promise.race(competing);
    };
    return {
        async base() {
            const { port } = await message(null, 10000);
            assert.ok(Number.isInteger(port) && port >= 1 && port <= 65535);
            return `http://127.0.0.1:${port}`;
        },
        async sample() {
            const metrics = await message("sample", 5000);
            for (const value of [metrics.cpuMicros, metrics.rssBytes, metrics.peakRssBytes]) assert.ok(Number.isSafeInteger(value) && value > 0);
            return metrics;
        },
        async stop() {
            const fallback = setTimeout(() => child.kill("SIGKILL"), 5000);
            try {
                if (child.connected) child.send("stop", error => { if (error && child.connected) child.disconnect(); });
                const [code, signal] = await exit;
                assert.equal(code, 0, `Core fixture termination: ${code}/${signal}`);
            } finally { clearTimeout(fallback); }
        }
    };
}

async function health(base) {
    const start = performance.now();
    const response = await fetch(`${base}/api/health`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(5000) });
    assert.equal(response.status, 200);
    assert.equal(typeof (await response.json()).status, "string");
    return elapsed(start);
}

module.exports = { bootCore, health };
