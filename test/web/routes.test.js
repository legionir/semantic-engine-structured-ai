"use strict";

/*
|--------------------------------------------------------------------------
| Web backend boundary — EXECUTION_PLAN Phase 23
|--------------------------------------------------------------------------
|
| Locks the complete method/path inventory and the extracted HTTP seams.
| web.test.js remains the end-to-end HTTP suite; this file adds
| focused checks for routing, middleware, body/response helpers and modular
| server lifecycle.
|--------------------------------------------------------------------------
*/

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { Readable } = require("stream");

const WORKSPACE = fs.mkdtempSync(path.join(os.tmpdir(), "phase23-web-"));
process.env.WORKSPACE_ROOT = WORKSPACE;
process.env.AGENT_VERBOSE = "0";
process.env.AGENT_PRINT_FINAL = "0";

const REPO = path.resolve(__dirname, "..", "..");
const web = require(path.join(REPO, "web", "server"));
const { ROUTES, keys, assertUnique } = require(path.join(REPO, "web", "server", "RouteInventory"));
const apiSurface = require(path.join(REPO, "test", "fixtures", "api-surface.json"));
const { Router } = require(path.join(REPO, "web", "server", "Router"));
const body = require(path.join(REPO, "web", "server", "RequestBody"));
const response = require(path.join(REPO, "web", "server", "Response"));
const middleware = require(path.join(REPO, "web", "server", "Middleware"));
const { SseHub } = require(path.join(REPO, "web", "server", "SseHub"));
const controllers = require(path.join(REPO, "web", "server", "controllers"));
const services = require(path.join(REPO, "web", "server", "services"));

const results = [];


async function test(name, fn) {

    try {
        await fn();
        results.push({ name, ok: true });
        console.log(`  ok   ${name}`);
    } catch (error) {
        results.push({ name, ok: false, error });
        console.log(`  FAIL ${name}`);
        console.log(`       ${error.message}`);
    }
}


function fakeResponse() {

    return {
        status: null,
        headers: null,
        chunks: [],
        writeHead(status, headers) {
            this.status = status;
            this.headers = headers;
        },
        write(chunk) {
            this.chunks.push(String(chunk));
        },
        end(chunk) {
            if (chunk !== undefined) {
                this.chunks.push(String(chunk));
            }
            this.ended = true;
        }
    };
}


function fakeRequest(text) {

    return Readable.from([text]);
}


async function main() {

    await test("the complete route inventory is unique and method-aware", async () => {

        assert.equal(assertUnique(), true);
        assert.equal(ROUTES.length, 176);

        const required = [
            "GET /auth/status",
            "POST /auth/login",
            "POST /auth/logout",
            "GET /api/events",
            "GET /api/state",
            "GET /api/agent-os/v1/cards",
            "GET /api/agent-os/v1/package-history",
            "GET /api/agent-os/v1/system",
            "GET /api/agent-os/v1/core-resource-status",
            "GET /api/agent-os/v1/validation-status",
            "GET /api/agent-os/v1/owner-desktop",
            "PUT /api/agent-os/v1/owner-desktop",
            "GET /api/agent-os/v1/notes",
            "PUT /api/agent-os/v1/notes",
            "GET /api/mcp",
            "POST /api/mcp",
            "DELETE /api/mcp/:name",
            "POST /api/mcp/:name/enabled",
            "POST /api/mcp/:name/reconnect",
            "GET /api/mcp/catalog",
            "POST /api/mcp/catalog/:id/activate",
            "POST /api/mcp/catalog/:name/deactivate",
            "GET /api/mcp/prerequisites",
            "GET /api/mcp/prerequisites/:id/install",
            "POST /api/mcp/prerequisites/:id/install",
            "GET /api/secrets",
            "PUT /api/secrets/:name",
            "DELETE /api/secrets/:name",
            "GET /api/sessions",
            "POST /api/sessions",
            "GET /api/sessions/:id",
            "POST /api/sessions/:id",
            "DELETE /api/sessions/:id",
            "GET /api/calls",
            "GET /api/calls/:key",
            "GET /api/models",
            "POST /api/tasks",
            "GET /api/queue",
            "DELETE /api/queue",
            "PATCH /api/queue/:itemId",
            "DELETE /api/queue/:itemId",
            "POST /api/queue/resume",
            "POST /api/rewind",
            "GET /api/projects",
            "POST /api/projects",
            "GET /api/projects/:projectId",
            "PATCH /api/projects/:projectId",
            "DELETE /api/projects/:projectId",
            "GET /api/projects/:projectId/state",
            "GET /api/projects/:projectId/desktop-summary",
            "GET /api/projects/:projectId/configuration-summary",
            "POST /api/projects/:projectId/manifest-validation",
            "GET /api/projects/:projectId/manifest-validation/:taskId",
            "GET /api/projects/:projectId/sessions",
            "GET /api/projects/:projectId/memory-summary",
            "GET /api/projects/:projectId/events",
            "POST /api/projects/:projectId/cancel",
            "POST /api/projects/:projectId/chat",
            "POST /api/projects/:projectId/tasks",
            "GET /api/projects/:projectId/jobs/:jobId",
            "GET /api/projects/:projectId/jobs",
            "GET /api/projects/:projectId/metrics",
            "GET /api/projects/:projectId/usage",
            "GET /api/projects/:projectId/health",
            "GET /api/conversations",
            "GET /api/projects/:projectId/queue",
            "POST /api/projects/:projectId/queue",
            "DELETE /api/projects/:projectId/queue",
            "PATCH /api/projects/:projectId/queue/:itemId",
            "DELETE /api/projects/:projectId/queue/:itemId",
            "POST /api/projects/:projectId/queue/resume",
            "POST /api/projects/:projectId/correction",
            "POST /api/projects/:projectId/rewind",
            "POST /api/projects/:projectId/clear",
            "GET /api/projects/:projectId/discussions",
            "POST /api/projects/:projectId/discussions",
            "GET /api/projects/:projectId/discussions/:discussionId",
            "GET /api/discussion/personas",
            "POST /api/discussion",
            "POST /api/approvals/:id",
            "POST /api/cancel",
            "POST /api/clear",
            "POST /api/approval-mode",
            "GET /api/settings",
            "POST /api/settings",
            "GET /api/settings/providers/:id",
            "PATCH /api/settings/providers/:id",
            "DELETE /api/settings/providers/:id",
            "POST /api/settings/providers/:id/enabled",
            "GET /api/stats",
            "GET /api/metrics",
            "GET /api/usage",
            "GET /api/health",
            "GET /api/logs",
            "POST /api/logs",
            "DELETE /api/logs",
            "GET /api/interrupted",
            "POST /api/interrupted/:id/resume",
            "DELETE /api/interrupted/:id",
            "GET /api/project-clones",
            "POST /api/project-clones",
            "GET /api/project-clones/:id",
            "GET /api/system",
            "POST /api/system/processes/:id/stop",
            "GET /api/system/processes",
            "GET /api/system/processes/:id/stream",
            "POST /api/system/processes/:id/input",
            "POST /api/system/processes/:id/signal",
            "GET /api/dashboard",
            "GET /api/dashboard/stream",
            "GET /api/dashboard/widgets/:id/data",
            "PUT /api/dashboard/widgets/:id",
            "DELETE /api/dashboard/widgets/:id",
            "GET /api/chats",
            "POST /api/chats",
            "GET /api/chats/:id",
            "DELETE /api/chats/:id",
            "POST /api/chats/:id/messages",
            "POST /api/chats/:id/stop",
            "GET /api/preview",
            "POST /api/preview/links",
            "POST /api/preview/tunnels",
            "DELETE /api/preview/tunnels/:id",
            "POST /api/preview/request",
            "GET /api/logs/stream",
            "GET /api/logs/download",
            "GET /api/terminal",
            "POST /api/terminal",
            "GET /api/terminal/:id/stream",
            "POST /api/terminal/:id/input",
            "POST /api/terminal/:id/resize",
            "DELETE /api/terminal/:id",
            "GET /api/files",
            "POST /api/files",
            "DELETE /api/files",
            "GET /api/files/content",
            "PUT /api/files/content",
            "POST /api/files/rename",
            "POST /api/files/copy",
            "POST /api/files/extract",
            "GET /api/files/download",
            "PUT /api/files/upload",
            "GET /api/skills",
            "PUT /api/skills/prompt",
            "POST /api/skills/prompt/reset",
            "GET /api/agents",
            "GET /api/agents/:name",
            "PUT /api/agents/:name",
            "DELETE /api/agents/:name",
            "GET /api/projects/:projectId/agents",
            "POST /api/projects/:projectId/agents",
            "PUT /api/projects/:projectId/agents/:name",
            "DELETE /api/projects/:projectId/agents/:name",
            "GET /api/snapshots",
            "POST /api/snapshots/git-init",
            "GET /api/snapshots/:runId",
            "POST /api/snapshots/:runId/revert",
            "POST /api/snapshots/:runId/decision",
            "POST /api/review",
            "POST /api/runs/extend-budget",
            "GET /api/schedules",
            "POST /api/schedules",
            "PATCH /api/schedules/:id",
            "DELETE /api/schedules/:id",
            "POST /api/schedules/:id/run",
            "POST /api/schedules/:id/webhook",
            "POST /hooks/schedules/:id",
            "GET /api/update",
            "POST /api/update/check",
            "POST /api/update/apply",
            "POST /api/update/rollback",
            "POST /api/update/restart",
            "POST /api/update/cancel",
            "GET /",
            "GET /projects",
            "GET /projects/:projectId"
        ];

        assert.deepEqual(keys(), required);
        assert.deepEqual(apiSurface.method_paths, required);
    });


    await test("Router matches exact paths and named parameters without decoding twice", async () => {

        const router = new Router();
        let seen = null;

        router.get(
            "/api/projects/:projectId/sessions",
            request => { seen = request; }
        );
        router.post(
            "/api/projects/:projectId/tasks",
            request => { seen = request; }
        );

        const req = { method: "GET", url: "/api/projects/project%2Fa/sessions", headers: { host: "localhost" } };
        const res = fakeResponse();
        await router.handle(req, res);

        assert.equal(seen.params.projectId, "project/a");
        assert.equal(seen.route.name, "GET /api/projects/:projectId/sessions");

        const matched = router.match("POST", "/api/projects/a/tasks");
        assert.equal(matched.params.projectId, "a");
        assert.equal(router.match("DELETE", "/api/projects/a/tasks"), null);
    });


    await test("RequestBody enforces the bounded JSON contract", async () => {

        assert.deepEqual(await body.readBody(fakeRequest("")), {});
        assert.deepEqual(
            await body.readBody(fakeRequest('{"task":"run"}')),
            { task: "run" }
        );

        await assert.rejects(
            () => body.readBody(fakeRequest("not-json")),
            /request body is not valid JSON/
        );

        await assert.rejects(
            () => body.readBody(fakeRequest("123456"), { maxBytes: 3 }),
            /request body is too large/
        );
    });


    await test("SA-F-005: a multi-byte character split across chunks decodes intact", async () => {

        /* "日本語" is 9 UTF-8 bytes; slice the buffer so a 3-byte
           character is cut in half between two incoming chunks. */

        const payload = Buffer.from(JSON.stringify({ task: "日本語" }), "utf8");
        const cut = payload.indexOf(Buffer.from([0x96])) + 1; /* mid-character */

        const splitRequest = () => Readable.from([
            payload.subarray(0, cut),
            payload.subarray(cut)
        ]);

        const parsed = await body.readBody(splitRequest());

        assert.deepEqual(parsed, { task: "日本語" });
        assert.ok(!JSON.stringify(parsed).includes("\uFFFD"), "no replacement char");
    });


    await test("Response and SseHub preserve JSON and SSE wire shapes", async () => {

        const json = fakeResponse();
        response.sendJson(json, 202, { accepted: true });
        assert.equal(json.status, 202);
        assert.deepEqual(JSON.parse(json.chunks[0]), { accepted: true });
        assert.match(json.headers["content-type"], /application\/json/);

        const clients = new Set();
        const hub = new SseHub({ clients, keepAliveMs: 60_000 });
        const req = new (require("events").EventEmitter)();
        const sse = fakeResponse();
        hub.attach(req, sse, { res: sse, projectId: null }, { type: "snapshot" });
        hub.broadcast({ type: "run:start" });

        assert.equal(sse.status, 200);
        assert.match(sse.chunks[0], /"type":"snapshot"/);
        assert.match(sse.chunks[1], /"type":"run:start"/);
        assert.equal(hub.size(), 1);
        hub.close();
        assert.equal(sse.ended, true);
    });


    await test("console session expiry and eviction close tracked connections", async () => {
        const ConsoleSessions = require(path.join(REPO, "web", "server", "ConsoleSessions"));
        let now = 100;
        const sessions = new ConsoleSessions({ ttlMs: () => 50, max: () => 1, now: () => now });
        try {
            const closed = [];
            const first = sessions.issue({ label: "first" });
            sessions.track(first.id, () => closed.push("first"));
            const second = sessions.issue({ label: "second" });
            assert.deepEqual(closed, ["first"]);
            assert.equal(sessions.get(first.id), null);
            sessions.track(second.id, () => closed.push("second"));
            now += 50;
            assert.equal(sessions.get(second.id), null);
            assert.deepEqual(closed, ["first", "second"]);
        } finally {
            sessions.close();
        }
    });

    await test("Middleware centralizes authentication, origin and rate limits", async () => {

        assert.equal(middleware.tokenMatches("é", "x"), false);
        assert.equal(middleware.tokenMatches("é", "é"), true);
        assert.equal(middleware.tokenMatches("", ""), false);
        const auth = {
            resolve: (candidate, expected) =>
                candidate === expected
                    ? { master: true }
                    : null
        };
        const req = {
            headers: {
                authorization: "Bearer secret",
                host: "console.test",
                origin: "https://console.test"
            },
            socket: { remoteAddress: "127.0.0.1" }
        };
        const url = new URL("https://console.test/api/state");

        const result = middleware.authenticate({
            req,
            url,
            consoleToken: "secret",
            consoleAuth: auth
        });

        assert.equal(result.authenticated, true);
        assert.equal(middleware.sameOrigin(req.headers.origin, req.headers.host), true);
        assert.equal(middleware.sameOrigin("https://other.test", req.headers.host), false);
        assert.equal(middleware.sameOrigin("https://proxy.example", "127.0.0.1:3000", "proxy.example"), true);
        assert.equal(middleware.sameOrigin("https://evil.example", "127.0.0.1:3000", "proxy.example"), false);
        assert.equal(middleware.sameOrigin("https://evil.example/path", "127.0.0.1:3000", "evil.example/path"), false);

        const responseHeaders = {};
        const mockRes = { setHeader: (k, v) => { responseHeaders[k] = v; } };
        const { setConsoleCookie } = require(path.join(REPO, "web", "server", "Response"));
        setConsoleCookie(mockRes, "structured_ai_console", "tok", { headers: {} });
        assert.match(responseHeaders["set-cookie"], /SameSite=Strict/);
        setConsoleCookie(mockRes, "structured_ai_console", "tok", { headers: { "x-forwarded-proto": "https" } }, { trustForwarded: false });
        assert.match(responseHeaders["set-cookie"], /SameSite=Strict/);
        setConsoleCookie(mockRes, "structured_ai_console", "tok", { headers: { "x-forwarded-proto": "https" } });
        assert.match(responseHeaders["set-cookie"], /SameSite=None/);
        assert.match(responseHeaders["set-cookie"], /Secure/);
        assert.match(responseHeaders["set-cookie"], /Partitioned/);

        assert.equal(middleware.isTrustedProxy({ socket: { remoteAddress: "127.0.0.1" } }, ""), false);
        assert.equal(middleware.isTrustedProxy({ socket: { remoteAddress: "::ffff:127.0.0.1" } }, "127.0.0.1"), true);
        assert.equal(middleware.isTrustedProxy({ socket: { remoteAddress: "10.0.0.5" } }, "127.0.0.1"), false);

        const sessionUrl = new URL("http://127.0.0.1/api/events?session=abc");
        assert.equal(middleware.requestPasswordSession({ method: "GET", headers: {} }, sessionUrl), "abc", "a stream or download may carry the session in its address");
        assert.equal(middleware.requestPasswordSession({ method: "POST", headers: {} }, sessionUrl), null, "a write never takes the session from the address");
        assert.equal(middleware.requestPasswordSession({ method: "POST", headers: { "x-console-session": "abc" } }, sessionUrl), "abc", "a write sends it as a header");

        const limiter = new middleware.RateLimiter({ limit: 1, windowMs: 60_000 });
        assert.equal(limiter.allow(req), true);
        assert.equal(limiter.allow(req), false);
        /* S2-4 / B4: a refused client is told when its window resets (Retry-After) */
        const wait = limiter.retryAfterMs(req);
        assert.ok(wait > 59_000 && wait <= 60_000, `the rest of the window (${wait} ms)`);
        assert.equal(new middleware.RateLimiter({ limit: 5 }).retryAfterMs(req), 0, "a client within its limit waits for nothing");

        /* overflow drops only expired/oldest windows — never every counter */
        const bounded = new middleware.RateLimiter({ limit: 2, windowMs: 60_000, maxKeys: 3 });
        const fake = ip => ({ socket: { remoteAddress: ip } });
        assert.equal(bounded.allow(fake("10.0.0.1")), true);
        assert.equal(bounded.allow(fake("10.0.0.1")), true);
        assert.equal(bounded.allow(fake("10.0.0.1")), false, "limit still applies");
        assert.equal(bounded.allow(fake("10.0.0.2")), true);
        assert.equal(bounded.allow(fake("10.0.0.3")), true);
        assert.equal(bounded.allow(fake("10.0.0.4")), true, "a fourth key is accepted");
        assert.equal(bounded.windows.size, 3, "only the oldest key was evicted");
        assert.equal(bounded.allow(fake("10.0.0.1")), false, "the active counter of a kept key survived the overflow");

        /* a flood of throwaway keys must not reset another client's window */
        const login = new middleware.RateLimiter({ limit: 5, windowMs: 60_000, maxKeys: 10 });
        for (let i = 0; i < 5; i++) login.allow(fake("10.1.1.9"));
        assert.equal(login.allow(fake("10.1.1.9")), false, "victim is at the limit");
        for (let i = 0; i < 50; i++) login.allow(fake(`10.2.2.${i % 250}`));
        assert.equal(login.allow(fake("10.1.1.9")), false, "the flood never reset the victim's counter");

        /* behind a trusted proxy the forwarded client is the key; without
           the trust the header is ignored (no spoofed fresh windows) */
        const viaChain = { socket: { remoteAddress: "127.0.0.1" }, headers: { "x-forwarded-for": "203.0.113.7, 10.0.0.1" } };
        assert.equal(middleware.clientIpOf(viaChain, "127.0.0.1,10.0.0.1"), "203.0.113.7");
        assert.equal(middleware.clientIpOf(viaChain, "127.0.0.1"), "10.0.0.1");
        assert.equal(middleware.clientIpOf(viaChain, ""), "127.0.0.1");
        const invalidHop = { socket: { remoteAddress: "127.0.0.1" }, headers: { "x-forwarded-for": "unknown, 10.0.0.1" } };
        assert.equal(middleware.clientIpOf(invalidHop, "127.0.0.1,10.0.0.1"), "10.0.0.1");

        const proxied = new middleware.RateLimiter({
            limit: 1,
            windowMs: 60_000,
            keyFor: r => middleware.clientIpOf(r, "127.0.0.1")
        });
        const behindProxy = (client, peer = "127.0.0.1") => ({
            socket: { remoteAddress: peer },
            headers: { "x-forwarded-for": client }
        });
        assert.equal(proxied.allow(behindProxy("203.0.113.7")), true);
        assert.equal(proxied.allow(behindProxy("203.0.113.8")), true, "two clients behind one proxy get independent windows");
        assert.equal(proxied.allow(behindProxy("203.0.113.7")), false, "each forwarded client keeps its own count");
    });


    await test("the proxy examples never write the console credential to an access log", async () => {

        const nginx = fs.readFileSync(path.join(REPO, "deploy", "nginx.conf.example"), "utf8");

        /* log_format lives at the http level, so the example ships it as a
           copy-in comment (same pattern as the map directive below) */
        assert.match(nginx, /#\s+log_format console/, "nginx shows a named log format to copy in");
        assert.match(nginx, /log_format console[\s\S]*?\$uri/, "the format records the path, not the query");
        assert.doesNotMatch(
            nginx.split("\n").filter(line => line.includes("log_format")).join("\n"),
            /\$request_uri|\$args/,
            "the format must not record the query string (it carries ?token=)"
        );

        const activeLogLines = nginx
            .split("\n")
            .filter(line => !line.trim().startsWith("#") && /\blog_format\b|\baccess_log\b/.test(line));

        assert.ok(activeLogLines.length >= 1, "the server block activates the safe format");
        assert.doesNotMatch(
            activeLogLines.join("\n"),
            /\$request_uri|\$args/,
            "no active log line records the query string"
        );
        assert.match(nginx, /access_log\s+\/var\/log\/nginx\/\S+\s+console;/, "the access log uses the safe format");

        const caddy = fs.readFileSync(path.join(REPO, "deploy", "Caddyfile.example"), "utf8");
        const active = caddy.split("\n").filter(line => !line.trim().startsWith("#")).join("\n");

        assert.doesNotMatch(active, /^\s*log\s*$/m, "the Caddy example enables no access log by default");
        assert.match(caddy, /token/, "the example warns why the query string must stay out of logs");
        assert.match(caddy, /iframe/, "the example documents the iframe-embedding cookie limitation");
    });


    await test("domain services and controllers have explicit injected boundaries", async () => {

        const state = { status: "idle", discussion: null };
        let started = null;
        const taskService = new services.TaskService({
            state,
            startTask: (task, options) => {
                started = { task, options };
                return "run";
            }
        });
        const taskController = new controllers.TaskController({ taskService });

        assert.equal(taskService.busy(), false);
        assert.equal(taskController.start("verify", { projectId: "a" }), "run");
        assert.deepEqual(started, { task: "verify", options: { projectId: "a" } });

        const settings = { all: () => [{ key: "x" }], set: (key, value) => `${key}:${value}` };
        const settingsController = new controllers.SettingsController({
            settingsService: new services.SettingsService({ runtime: { settings } })
        });
        assert.deepEqual(settingsController.list(), [{ key: "x" }]);
        assert.equal(settingsController.set("x", 1), "x:1");
    });


    await test("the canonical server exposes the route/controller graph", async () => {

        const runtime = require(path.join(REPO, "agent", "agent"));
        const app = web.createServer(runtime);
        try {
            assert.equal(app.mode, "modular");
            assert.equal(app.routeInventory.length, ROUTES.length);
            assert.ok(app.controllers.task);
            assert.ok(app.controllers.project);
            assert.ok(app.services.events);
            assert.equal(typeof app.router.handle, "function");
        } finally {
            await app.close();
        }
    });


    await test("the canonical server preserves authenticated API and public static contracts", async () => {

        const runtime = require(path.join(REPO, "agent", "agent"));
        const app = web.createServer(runtime);
        const address = await app.listen(0, "127.0.0.1");
        const base = `http://127.0.0.1:${address.port}`;

        try {
            const unauthenticated = await fetch(`${base}/api/state`);
            assert.equal(unauthenticated.status, 401);
            /* Fully release the keep-alive response before server teardown;
               Windows Node 20/22 can otherwise retain project work briefly. */
            await unauthenticated.arrayBuffer();

            const authenticated = await fetch(`${base}/api/state`, {
                headers: { "x-console-token": app.token }
            });
            assert.equal(authenticated.status, 200);
            assert.equal((await authenticated.json()).status, "idle");

            const projects = await fetch(`${base}/api/projects`, {
                headers: { "x-console-token": app.token }
            });
            assert.equal(projects.status, 200);
            assert.ok(Array.isArray((await projects.json()).projects));

            const page = await fetch(`${base}/projects/any-project`);
            assert.equal(page.status, 200);
            assert.match(await page.text(), /structured-ai|<!doctype html/i);

        } finally {
            await app.close();
        }
    });


    const runtime = require(path.join(REPO, "agent", "agent"));
    await runtime.eventstore.flush();
    await runtime.journal.flush();

    try {
        fs.rmSync(WORKSPACE, {
            recursive: true,
            force: true,
            maxRetries: 20,
            retryDelay: 100
        });
    } catch (error) {
        /* Windows AV/indexing can briefly retain a handle after every HTTP
           server and persistence writer has been closed. This is an OS-temp
           cleanup issue, not a route-contract failure; report it, don't turn
           a passing API suite red. */
        if (process.platform !== "win32" || !["EBUSY", "EPERM"].includes(error.code)) {
            throw error;
        }
        console.warn(`  cleanup deferred for temporary workspace (${error.code})`);
    }
    const failed = results.filter(item => !item.ok);
    console.log(`\n${results.length - failed.length}/${results.length} passed`);
    process.exit(failed.length === 0 ? 0 : 1);
}


main().catch(error => {
    console.error(error);
    process.exit(1);
});
