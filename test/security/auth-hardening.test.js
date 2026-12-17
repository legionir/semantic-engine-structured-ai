"use strict";

/* Plan S8: token in the address only for GET, weak tokens on public hosts,
   frame-ancestors, and cookie writes without an Origin. */

const assert = require("assert");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const { removeTempDirs } = require("../helpers/cleanup");

const WORKSPACE = fs.mkdtempSync(path.join(os.tmpdir(), "auth-hardening-"));
const DATA_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "auth-hardening-data-"));

process.env.WORKSPACE_ROOT = WORKSPACE;
process.env.STRUCTURED_AI_DATA_HOME = DATA_HOME;
process.env.STRUCTURED_AI_TRUST_FILE = path.join(DATA_HOME, "trusted-workspaces.json");
process.env.AGENT_APPROVAL = "auto";
process.env.PROCESS_SANDBOX_MODE = "test";
process.env.AGENT_VERBOSE = "0";
process.env.AGENT_PRINT_FINAL = "0";

const REPO = path.resolve(__dirname, "..", "..");
const results = [];

async function test(name, fn) {
    try {
        await fn();
        results.push(true);
        console.log(`  ok   ${name}`);
    } catch (error) {
        results.push(false);
        console.log(`  FAIL ${name}\n       ${error && error.stack || error}`);
    }
}


function request(port, method, url, headers = {}, body = null) {
    return new Promise((resolve, reject) => {
        const req = http.request({ host: "127.0.0.1", port, method, path: url, headers: { ...headers, ...(body ? { "content-type": "application/json" } : {}) } }, res => {
            let text = "";
            res.on("data", chunk => { text += chunk; });
            res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, text }));
        });
        req.on("error", reject);
        req.end(body ? JSON.stringify(body) : undefined);
    });
}


async function main() {

    const runtime = require(path.join(REPO, "agent", "agent.js"));
    const { createServer } = require(path.join(REPO, "web", "server.js"));
    const { weakTokenRefusal } = require(path.join(REPO, "agent", "cli", "ServeCommand.js"));

    const server = createServer(runtime, { apiRateLimit: 1000 });
    const { port } = await server.listen(0, "127.0.0.1");
    const token = server.token;
    const cookie = `structured_ai_console=${token}`;

    await test("a token in the address is refused for a write, accepted for a read", async () => {
        const write = await request(port, "POST", `/api/tasks?token=${encodeURIComponent(token)}`, {}, { task: "x" });
        assert.equal(write.status, 401, write.text);
        const read = await request(port, "GET", `/api/projects?token=${encodeURIComponent(token)}`);
        assert.equal(read.status, 200, read.text);
    });

    await test("pages carry frame-ancestors 'none' unless desktop requests same-origin framing", async () => {
        for (const url of ["/", "/console"]) {
            const page = await request(port, "GET", url);
            assert.match(String(page.headers["content-security-policy"]), /frame-ancestors 'none'/, url);
        }
        for (const url of ["/?desktop=1", "/console?desktop=1"]) {
            const page = await request(port, "GET", url);
            assert.match(String(page.headers["content-security-policy"]), /frame-ancestors 'self'/, url);
        }
        try {
            runtime.settings.set("CONSOLE_FRAME_ANCESTORS", "https://portal.example.com");
            assert.match(String((await request(port, "GET", "/console")).headers["content-security-policy"]), /frame-ancestors https:\/\/portal\.example\.com/);
            runtime.settings.set("CONSOLE_FRAME_ANCESTORS", "* ; script-src *");
            assert.match(String((await request(port, "GET", "/console")).headers["content-security-policy"]), /frame-ancestors 'none'$/, "a value with ; cannot add directives");
        } finally {
            runtime.settings.reset("CONSOLE_FRAME_ANCESTORS");
        }
    });

    await test("a cookie write without Origin needs Sec-Fetch-Site: same-origin; header credentials are exempt", async () => {
        const bare = await request(port, "POST", "/api/projects", { cookie }, { name: "x" });
        assert.equal(bare.status, 403, bare.text);
        assert.match(bare.text, /Sec-Fetch-Site/);
        const crossSite = await request(port, "POST", "/api/projects", { cookie, "sec-fetch-site": "cross-site" }, { name: "x" });
        assert.equal(crossSite.status, 403);
        const sameSite = await request(port, "POST", "/api/projects", { cookie, "sec-fetch-site": "same-origin" }, {});
        assert.notEqual(sameSite.status, 403, sameSite.text);
        const withOrigin = await request(port, "POST", "/api/projects", { cookie, origin: `http://127.0.0.1:${port}`, host: `127.0.0.1:${port}` }, {});
        assert.notEqual(withOrigin.status, 403, withOrigin.text);
        const bearer = await request(port, "POST", "/api/projects", { authorization: `Bearer ${token}` }, {});
        assert.notEqual(bearer.status, 403, bearer.text);
    });

    await test("a short token on a public address is refused, on loopback it is not", () => {
        assert.match(weakTokenRefusal("12345678", "0.0.0.0", false), /only 8 characters[\s\S]*--allow-weak-token/);
        assert.equal(weakTokenRefusal("12345678", "0.0.0.0", true), null);
        for (const host of ["127.0.0.1", "localhost", "::1", "[::1]"]) assert.equal(weakTokenRefusal("12345678", host, false), null, host);
        assert.equal(weakTokenRefusal("", "0.0.0.0", false), null, "no token: a random one is generated");
        assert.equal(weakTokenRefusal("x".repeat(24), "0.0.0.0", false), null);
    });

    await test("agent --serve --host 0.0.0.0 with an 8-character token stops with a clear message", () => {
        const run = spawnSync(process.execPath, [path.join(REPO, "bin", "agent.js"), "--serve", "0", "--host", "0.0.0.0", "-w", WORKSPACE], {
            env: { ...process.env, AGENT_CONSOLE_TOKEN: "12345678", PORT: "" },
            encoding: "utf8",
            timeout: 30000
        });
        assert.notEqual(run.status, 0);
        assert.match(`${run.stderr}${run.stdout}`, /AGENT_CONSOLE_TOKEN is only 8 characters/);
    });

    await server.close();
    removeTempDirs([WORKSPACE, DATA_HOME]);
    console.log(`\n${results.filter(Boolean).length}/${results.length} passed`);
    process.exit(results.every(Boolean) ? 0 : 1);
}

main().catch(error => {
    console.error(error);
    process.exit(1);
});
