"use strict";

/*
|--------------------------------------------------------------------------
| Preview: an app on a local port, by path, subdomain or tunnel
|--------------------------------------------------------------------------
|
|   the port list, /proc/net parsing, the allowlist and the reserved ports
|   tickets work once, for one scope, and expire
|   path mode: only for the signed-in admin; the prefix is removed and
|   sent as X-Forwarded-Prefix; the console's credentials never reach the
|   app; redirects and cookies stay inside the prefix; WebSockets pass
|   subdomain mode: a one-time link signs the browser in; replay refused;
|   PREVIEW_PUBLIC_LINKS opens it to anyone
|   tunnels: the provider's address is read from its output; the gateway
|   asks for the same sign-in; a missing binary is a clear error
|   the API test panel's request
*/

const assert = require("assert");
const fs = require("fs");
const http = require("http");
const net = require("net");
const os = require("os");
const path = require("path");
const { EventEmitter } = require("events");
const { PassThrough } = require("stream");
const { removeTempDirs } = require("../helpers/cleanup");

const WORKSPACE = fs.mkdtempSync(path.join(os.tmpdir(), "preview-"));
const DATA_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "preview-data-"));
const SCOPED = "scoped-token-preview";

process.env.WORKSPACE_ROOT = WORKSPACE;
process.env.STRUCTURED_AI_DATA_HOME = DATA_HOME;
process.env.STRUCTURED_AI_TRUST_FILE = path.join(DATA_HOME, "trusted-workspaces.json");
process.env.AGENT_APPROVAL = "auto";
process.env.PROCESS_SANDBOX_MODE = "test";
process.env.AGENT_VERBOSE = "0";
process.env.AGENT_PRINT_FINAL = "0";
process.env.AGENT_CONSOLE_TOKENS = JSON.stringify({
    [SCOPED]: { allowedProjects: ["*"], permissions: ["project:read", "project:write"] }
});

const REPO = path.resolve(__dirname, "..", "..");
const ports = require(path.join(REPO, "web", "server", "preview", "ports"));
const proxy = require(path.join(REPO, "web", "server", "preview", "proxy"));
const { createTickets } = require(path.join(REPO, "web", "server", "preview", "tickets"));
const { createPreview, parseDomain } = require(path.join(REPO, "web", "server", "preview", "gateway"));
const results = [];


async function test(name, fn) {

    try {
        await fn();
        results.push(true);
        console.log(`  ok   ${name}`);
    } catch (error) {
        results.push(false);
        console.log(`  FAIL ${name}`);
        console.log(`       ${error && error.stack || error}`);
    }
}


/* the "app": echoes what it received; /go redirects; /cookie sets one; upgrades answer 101 */
function startApp() {

    const seen = [];
    const server = http.createServer((req, res) => {

        let body = "";
        req.setEncoding("utf8");
        req.on("data", chunk => (body += chunk));
        req.on("end", () => {
            seen.push({ url: req.url, headers: req.headers, body });
            if (req.url === "/go") {
                res.writeHead(302, { location: `http://localhost:${server.address().port}/login` });
                return res.end();
            }
            if (req.url === "/cookie") {
                res.writeHead(200, { "set-cookie": ["theme=dark; Path=/; HttpOnly", "plain=1"] });
                return res.end("ok");
            }
            res.writeHead(200, { "content-type": "application/json", "x-app": "yes" });
            res.end(JSON.stringify({ url: req.url, method: req.method, body }));
        });
    });

    server.on("upgrade", (req, socket) => {
        seen.push({ url: req.url, headers: req.headers, upgrade: true });
        socket.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n");
        socket.on("data", chunk => socket.write(chunk));
        socket.on("end", () => socket.end());
        socket.on("error", () => socket.destroy());
    });

    return new Promise(resolve => server.listen(0, "127.0.0.1", () => resolve({ server, seen, port: server.address().port })));
}


/* http.request, so the Host header can be chosen */
function raw(port, method, url, { headers = {}, body } = {}) {

    return new Promise((resolve, reject) => {
        const req = http.request({ host: "127.0.0.1", port, method, path: url, headers }, res => {
            let text = "";
            res.setEncoding("utf8");
            res.on("data", chunk => (text += chunk));
            res.on("end", () => {
                let json = null;
                try { json = JSON.parse(text); } catch { json = null; }
                resolve({ status: res.statusCode, headers: res.headers, text, json });
            });
        });
        req.on("error", reject);
        req.end(body);
    });
}


/* the first response line of a WebSocket handshake */
function upgrade(port, url, headers) {

    return new Promise((resolve, reject) => {
        const socket = net.connect(port, "127.0.0.1", () => {
            const lines = [`GET ${url} HTTP/1.1`, "Connection: Upgrade", "Upgrade: websocket", "Sec-WebSocket-Version: 13", "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ=="];
            for (const [name, value] of Object.entries(headers)) lines.push(`${name}: ${value}`);
            socket.write(`${lines.join("\r\n")}\r\n\r\n`);
        });
        let text = "";
        socket.setEncoding("utf8");
        socket.on("data", chunk => {
            text += chunk;
            if (text.includes("\r\n")) {
                socket.destroy();
                resolve(text.split("\r\n")[0]);
            }
        });
        socket.on("error", reject);
        socket.on("close", () => resolve(text.split("\r\n")[0]));
    });
}


function fakeChild() {
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.exitCode = null;
    child.killed = false;
    child.kill = () => {
        child.killed = true;
        setImmediate(() => child.emit("exit", null, "SIGTERM"));
        return true;
    };
    return child;
}


async function main() {

    /* ------------------------------------------------------------ units */

    await test("the allowlist takes ports and ranges and refuses anything else", () => {
        assert.deepStrictEqual(ports.parseAllowlist("3000, 5173,8000-8999"), [[3000, 3000], [5173, 5173], [8000, 8999]]);
        assert.throws(() => ports.parseAllowlist("80-20"), /reversed/);
        assert.throws(() => ports.parseAllowlist("http"), /not a port/);
        assert.throws(() => ports.parseAllowlist("70000"), /outside/);

        const check = ports.createPortPolicy({ allowlist: () => "3000-3999", reserved: () => new Set([3500]) });
        assert.strictEqual(check(3001).ok, true);
        assert.match(check(3500).error, /console itself/);
        assert.match(check(4000).error, /not in PREVIEW_PORTS/);
        assert.match(check("abc").error, /whole number/);
    });

    await test("listening sockets are read from /proc/net/tcp and tcp6 (loopback and wildcard only)", async () => {
        const v4 = [
            "  sl  local_address rem_address   st",
            "   0: 0100007F:0BB8 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000 0 1 1",
            "   1: 00000000:1F90 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000 0 2 1",
            "   2: 0A00000A:2328 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000 0 3 1",
            "   3: 0100007F:0BB8 0100007F:D431 01 00000000:00000000 00:00000000 00000000  1000 0 4 1"
        ].join("\n");
        const v6 = [
            "  sl  local_address                         remote_address                        st",
            "   0: 00000000000000000000000001000000:1435 00000000000000000000000000000000:0000 0A 0 0 0 0 0"
        ].join("\n");
        assert.deepStrictEqual(ports.parseProcNet(v4, 4), [{ address: "127.0.0.1", port: 3000 }, { address: "0.0.0.0", port: 8080 }]);
        assert.deepStrictEqual(ports.parseProcNet(v6, 6), [{ address: "::1", port: 5173 }]);

        const found = await ports.listening({ read: file => Promise.resolve(file.endsWith("6") ? v6 : v4) });
        assert.deepStrictEqual(found.ports.map(entry => entry.port), [3000, 5173, 8080]);

        const elsewhere = await ports.listening({ read: () => Promise.reject(new Error("ENOENT")) });
        assert.deepStrictEqual(elsewhere, { detected: false, ports: [] });
    });

    await test("a ticket opens one scope, once, for a minute; a session is bound to its scope", () => {
        let time = 1_000_000;
        const tickets = createTickets({ now: () => time });
        const ticket = tickets.issue("sub:3000");
        assert.strictEqual(tickets.redeem(ticket), "sub:3000");
        assert.strictEqual(tickets.redeem(ticket), null, "spent");
        assert.strictEqual(tickets.redeem(`${ticket.split(".")[0]}.forged`), null);
        const late = tickets.issue("sub:3000");
        time += 61_000;
        assert.strictEqual(tickets.redeem(late), null, "expired");

        const session = tickets.session("tun:abc");
        assert.strictEqual(tickets.verify(session, "tun:abc"), true);
        assert.strictEqual(tickets.verify(session, "tun:other"), false);
        assert.strictEqual(createTickets().verify(session, "tun:abc"), false, "another server start");
    });

    await test("the app never gets the console's credentials; redirects and cookies stay in the prefix", () => {
        assert.strictEqual(proxy.withoutPrivateCookies("a=1; structured_ai_console=t; structured_ai_preview=s; b=2"), "a=1; b=2");
        assert.strictEqual(proxy.withoutPrivateCookies("structured_ai_console_password=x"), null);
        assert.strictEqual(proxy.rewriteLocation("http://localhost:3000/login", { port: 3000, prefix: "/preview/3000" }), "/preview/3000/login");
        assert.strictEqual(proxy.rewriteLocation("/a", { port: 3000, prefix: "" }), "/a");
        assert.strictEqual(proxy.rewriteLocation("https://example.com/x", { port: 3000, prefix: "/preview/3000" }), "https://example.com/x");
        assert.strictEqual(proxy.rewriteCookie("t=1; Path=/; HttpOnly", "/preview/3000"), "t=1; Path=/preview/3000; HttpOnly");
        assert.strictEqual(proxy.rewriteCookie("t=1", "/preview/3000"), "t=1; Path=/preview/3000");
        assert.strictEqual(proxy.upstreamPath("/preview/3000/a?b=1", "/preview/3000"), "/a?b=1");
        assert.deepStrictEqual(parseDomain("https://Preview.Example.com:8443"), { scheme: "https", hostname: "preview.example.com", port: "8443" });
        assert.strictEqual(parseDomain("bad domain"), null);
    });

    /* ------------------------------------------------------------ tunnels */

    await test("a tunnel publishes its own guarded gateway and reads the address from the provider", async () => {

        const app = await startApp();
        const spawned = [];
        const preview = createPreview({
            settings: { get: key => ({ PREVIEW_PORTS: "1024-65535", PREVIEW_NGROK_AUTHTOKEN: "ngrok-secret" })[key] },
            consolePort: () => 1,
            spawn: (command, args, options) => {
                const child = fakeChild();
                spawned.push({ command, args, options, child });
                return child;
            }
        });

        try {
            const tunnel = await preview.startTunnel(app.port, "cloudflared");
            assert.strictEqual(tunnel.status, "starting");
            const { command, args, child } = spawned[0];
            assert.strictEqual(command, "cloudflared");
            const gatewayPort = Number(/127\.0\.0\.1:(\d+)/.exec(args.join(" "))[1]);
            assert.notStrictEqual(gatewayPort, app.port, "the provider publishes the gateway, not the app");

            child.stderr.write("INF Requesting new quick Tunnel on trycloudflare.com...\n");
            child.stderr.write("INF |  https://quiet-river-1234.trycloudflare.com  |\n");
            await new Promise(resolve => setImmediate(resolve));

            const running = (await preview.overview()).tunnels[0];
            assert.strictEqual(running.status, "running");
            assert.strictEqual(running.url, "https://quiet-river-1234.trycloudflare.com");

            assert.strictEqual((await raw(gatewayPort, "GET", "/")).status, 401, "private until signed in");

            const link = preview.link({ port: app.port, kind: "tunnel", tunnelId: tunnel.id, req: { headers: {}, socket: {} } });
            assert.match(link.url, /^https:\/\/quiet-river-1234\.trycloudflare\.com\/__preview\/auth\?ticket=/);

            const signIn = await raw(gatewayPort, "GET", link.url.replace(/^https:\/\/[^/]+/, ""), { headers: { "x-forwarded-proto": "https" } });
            assert.strictEqual(signIn.status, 302);
            const cookie = String(signIn.headers["set-cookie"]).split(";")[0];
            assert.match(String(signIn.headers["set-cookie"]), /HttpOnly; SameSite=Lax; Path=\/; Max-Age=\d+; Secure/);

            const page = await raw(gatewayPort, "GET", "/hello", { headers: { cookie } });
            assert.strictEqual(page.status, 200);
            assert.strictEqual(page.json.url, "/hello");
            assert.strictEqual(app.seen.at(-1).headers.cookie, undefined, "the preview cookie stays out of the app");

            const ngrok = await preview.startTunnel(app.port, "ngrok");
            assert.strictEqual(spawned[1].options.env.NGROK_AUTHTOKEN, "ngrok-secret");
            spawned[1].child.stdout.write(`${JSON.stringify({ lvl: "info", msg: "started tunnel", url: "https://ab12.ngrok-free.app" })}\n`);
            await new Promise(resolve => setImmediate(resolve));
            assert.strictEqual((await preview.overview()).tunnels.find(item => item.id === ngrok.id).url, "https://ab12.ngrok-free.app");

            assert.strictEqual(preview.stopTunnel(tunnel.id), true);
            assert.strictEqual(child.killed, true);
            await assert.rejects(raw(gatewayPort, "GET", "/"), "the gateway is closed with the tunnel");
            await assert.rejects(preview.startTunnel(app.port, "frp"), /provider must be one of/);
        } finally {
            preview.close();
            app.server.closeAllConnections?.();
            app.server.close();
        }
    });

    await test("a provider that is not installed fails with where to get it", async () => {

        const preview = createPreview({
            settings: { get: () => undefined },
            consolePort: () => 1,
            spawn: () => {
                const child = fakeChild();
                setImmediate(() => child.emit("error", Object.assign(new Error("spawn ngrok ENOENT"), { code: "ENOENT" })));
                return child;
            }
        });

        try {
            const tunnel = await preview.startTunnel(4321, "ngrok");
            await new Promise(resolve => setTimeout(resolve, 20));
            const failed = (await preview.overview()).tunnels.find(item => item.id === tunnel.id);
            assert.strictEqual(failed.status, "failed");
            assert.match(failed.error, /ngrok is not installed or not on PATH; install it from https:\/\/ngrok\.com/);
        } finally {
            preview.close();
        }
    });

    /* ------------------------------------------------------------ over the console */

    const runtime = require(path.join(REPO, "agent", "agent.js"));
    const settings = runtime.settings;
    const { createServer } = require(path.join(REPO, "web", "server.js"));

    const app = await startApp();
    const server = createServer(runtime, { apiRateLimit: 1000 });
    const address = await server.listen(0, "127.0.0.1");
    const consolePort = address.port;
    const admin = { authorization: `Bearer ${server.token}` };
    const json = { "content-type": "application/json" };

    const api = (method, url, body, headers = admin) =>
        raw(consolePort, method, url, { headers: { ...headers, ...(body ? json : {}) }, body: body ? JSON.stringify(body) : undefined });

    async function signIn(token) {
        const response = await api("POST", "/auth/login", { token }, {});
        assert.strictEqual(response.status, 200);
        return String(response.headers["set-cookie"]).split(";")[0];
    }

    const adminCookie = await signIn(server.token);
    const scopedCookie = await signIn(SCOPED);

    await test("GET /api/preview is for the admin and lists the app's port", async () => {

        const overview = await api("GET", "/api/preview");
        assert.strictEqual(overview.status, 200, overview.text);
        assert.strictEqual(overview.json.path, false, "path previews are off by default (plan S1)");
        assert.strictEqual(overview.json.subdomain, null);
        assert.strictEqual(overview.json.public_links, false);
        assert.deepStrictEqual(overview.json.providers, ["cloudflared", "ngrok"]);

        if (overview.json.detected) {
            const listed = overview.json.ports.find(entry => entry.port === app.port);
            assert.ok(listed && listed.allowed, JSON.stringify(overview.json.ports));
            const self = overview.json.ports.find(entry => entry.port === consolePort);
            assert.ok(self && !self.allowed, "the console's own port is listed as not openable");
        }

        assert.strictEqual((await api("GET", "/api/preview", null, { authorization: `Bearer ${SCOPED}` })).status, 403);
        assert.strictEqual((await api("GET", "/api/preview", null, {})).status, 401);
    });

    await test("plan S1: path previews are off until the operator trusts them", async () => {

        const signedIn = { cookie: adminCookie };
        const refused = await raw(consolePort, "GET", `/preview/${app.port}/`, { headers: signedIn });
        assert.strictEqual(refused.status, 403);
        assert.match(refused.text, /PREVIEW_PATH_TRUSTED/);
        assert.match(await upgrade(consolePort, `/preview/${app.port}/hmr`, { Host: `127.0.0.1:${consolePort}`, Cookie: adminCookie }), /^HTTP\/1\.1 403/);
        assert.strictEqual((await api("POST", "/api/preview/links", { port: app.port, kind: "path" })).status, 409);
        assert.strictEqual((await api("GET", "/api/preview")).json.path, false);
        settings.set("PREVIEW_PATH_TRUSTED", true);
        assert.strictEqual((await api("GET", "/api/preview")).json.path, true);
    });

    await test("path mode: the signed-in admin gets the app under /preview/<port>/", async () => {

        assert.strictEqual((await raw(consolePort, "GET", `/preview/${app.port}/`)).status, 401);
        assert.strictEqual((await raw(consolePort, "GET", `/preview/${app.port}/`, { headers: { cookie: scopedCookie } })).status, 401, "a scoped token is not the admin");

        const signedIn = { cookie: `${adminCookie}; app_pref=1`, "x-console-token": server.token };

        const moved = await raw(consolePort, "GET", `/preview/${app.port}?a=1`, { headers: signedIn });
        assert.strictEqual(moved.status, 301);
        assert.strictEqual(moved.headers.location, `/preview/${app.port}/?a=1`);

        const page = await raw(consolePort, "POST", `/preview/${app.port}/api/items?x=2`, { headers: { ...signedIn, "content-type": "text/plain" }, body: "hello" });
        assert.strictEqual(page.status, 200, page.text);
        assert.deepStrictEqual(page.json, { url: "/api/items?x=2", method: "POST", body: "hello" });
        assert.strictEqual(page.headers["x-app"], "yes");

        const seen = app.seen.at(-1).headers;
        assert.strictEqual(seen.cookie, "app_pref=1", "the console cookie is taken out");
        assert.strictEqual(seen["x-console-token"], undefined);
        assert.strictEqual(seen["x-forwarded-prefix"], `/preview/${app.port}`);
        assert.strictEqual(seen.host, `localhost:${app.port}`);

        const redirect = await raw(consolePort, "GET", `/preview/${app.port}/go`, { headers: signedIn });
        assert.strictEqual(redirect.headers.location, `/preview/${app.port}/login`);

        const cookies = await raw(consolePort, "GET", `/preview/${app.port}/cookie`, { headers: signedIn });
        assert.deepStrictEqual(cookies.headers["set-cookie"], [`theme=dark; Path=/preview/${app.port}; HttpOnly`, `plain=1; Path=/preview/${app.port}`]);

        assert.strictEqual((await raw(consolePort, "GET", `/preview/${consolePort}/`, { headers: signedIn })).status, 403, "never the console itself");

        settings.set("PREVIEW_PORTS", "1-1000");
        try {
            const refused = await raw(consolePort, "GET", `/preview/${app.port}/`, { headers: signedIn });
            assert.strictEqual(refused.status, 403);
            assert.match(refused.text, /not in PREVIEW_PORTS/);
        } finally {
            settings.reset("PREVIEW_PORTS");
        }

        const handshake = await upgrade(consolePort, `/preview/${app.port}/hmr`, { Host: `127.0.0.1:${consolePort}`, Cookie: adminCookie });
        assert.match(handshake, /^HTTP\/1\.1 101/);
        assert.strictEqual(app.seen.at(-1).url, "/hmr");
        assert.match(await upgrade(consolePort, `/preview/${app.port}/hmr`, { Host: `127.0.0.1:${consolePort}` }), /^HTTP\/1\.1 401/);
        assert.match(await upgrade(consolePort, "/api/events", { Host: `127.0.0.1:${consolePort}` }), /^$/, "no other upgrades");
    });

    await test("subdomain mode: a one-time link signs the browser in on <port>.<PREVIEW_DOMAIN>", async () => {

        assert.strictEqual((await api("POST", "/api/preview/links", { port: app.port, kind: "subdomain" })).status, 409);

        settings.set("PREVIEW_DOMAIN", "preview.test");

        try {
            const host = `${app.port}.preview.test:${consolePort}`;

            const closed = await raw(consolePort, "GET", "/", { headers: { host } });
            assert.strictEqual(closed.status, 401);
            assert.match(closed.text, /Sign in from the console/);

            const link = await api("POST", "/api/preview/links", { port: app.port, kind: "subdomain" });
            assert.strictEqual(link.status, 200, link.text);
            assert.strictEqual(link.json.public_url, `http://${app.port}.preview.test/`);
            const ticketPath = link.json.url.replace(/^http:\/\/[^/]+/, "");

            const signIn = await raw(consolePort, "GET", ticketPath, { headers: { host } });
            assert.strictEqual(signIn.status, 302);
            assert.strictEqual(signIn.headers.location, "/");
            const cookie = String(signIn.headers["set-cookie"]).split(";")[0];

            const page = await raw(consolePort, "GET", "/dashboard?q=1", { headers: { host, cookie } });
            assert.strictEqual(page.status, 200);
            assert.strictEqual(page.json.url, "/dashboard?q=1", "the app is at the root of its own origin");
            assert.strictEqual(app.seen.at(-1).headers["x-forwarded-host"], host);

            assert.strictEqual((await raw(consolePort, "GET", ticketPath, { headers: { host } })).status, 403, "a link works once");
            assert.strictEqual((await raw(consolePort, "GET", "/", { headers: { host: `1.preview.test:${consolePort}`, cookie } })).status, 401, "the cookie is for one port");
            assert.strictEqual((await raw(consolePort, "GET", "/api/state", { headers: { host, cookie, ...admin } })).json.url, "/api/state", "a preview host never serves the console");

            assert.match(await upgrade(consolePort, "/ws", { Host: host, Cookie: cookie }), /^HTTP\/1\.1 101/);
            assert.match(await upgrade(consolePort, "/ws", { Host: host }), /^HTTP\/1\.1 401/);

            settings.set("PREVIEW_PUBLIC_LINKS", true);
            assert.strictEqual((await raw(consolePort, "GET", "/open", { headers: { host } })).status, 200, "public links need no sign-in");
        } finally {
            settings.reset("PREVIEW_DOMAIN");
            settings.reset("PREVIEW_PUBLIC_LINKS");
        }
    });

    await test("links and tunnels refuse what they cannot open", async () => {
        const path = await api("POST", "/api/preview/links", { port: app.port, kind: "path" });
        assert.deepStrictEqual(path.json, { url: `/preview/${app.port}/`, public_url: null });
        assert.strictEqual((await api("POST", "/api/preview/links", { port: consolePort, kind: "path" })).status, 403);
        assert.strictEqual((await api("POST", "/api/preview/links", { port: app.port, kind: "ftp" })).status, 400);
        assert.strictEqual((await api("POST", "/api/preview/links", { port: app.port, kind: "tunnel", tunnel_id: "nope" })).status, 409);
        assert.strictEqual((await api("POST", "/api/preview/tunnels", { port: app.port, provider: "frp" })).status, 400);
        assert.strictEqual((await api("POST", "/api/preview/tunnels", { port: consolePort })).status, 403);
        assert.strictEqual((await api("DELETE", "/api/preview/tunnels/abcdefabcdef")).status, 404);
    });

    await test("the API test panel sends one request and reports the answer", async () => {

        const sent = await api("POST", "/api/preview/request", {
            port: app.port,
            method: "PUT",
            path: "/api/things/7?full=1",
            headers: [{ name: "X-Trace", value: "abc" }, { name: "", value: "ignored" }],
            body: "{\"name\":\"seven\"}"
        });
        assert.strictEqual(sent.status, 200, sent.text);
        assert.strictEqual(sent.json.status, 200);
        assert.deepStrictEqual(JSON.parse(sent.json.body), { url: "/api/things/7?full=1", method: "PUT", body: "{\"name\":\"seven\"}" });
        assert.ok(sent.json.headers.some(header => header.name === "x-app" && header.value === "yes"));
        assert.strictEqual(typeof sent.json.duration_ms, "number");
        assert.strictEqual(app.seen.at(-1).headers["x-trace"], "abc");

        assert.strictEqual((await api("POST", "/api/preview/request", { port: app.port, headers: [{ name: "bad name", value: "1" }] })).status, 400);
        assert.strictEqual((await api("POST", "/api/preview/request", { port: app.port, path: "//evil" })).status, 400);
        assert.strictEqual((await api("POST", "/api/preview/request", { port: app.port, method: "TRACE" })).status, 400);
        assert.strictEqual((await api("POST", "/api/preview/request", { port: consolePort })).status, 403);

        const idle = await new Promise(resolve => {
            const probe = net.createServer();
            probe.listen(0, "127.0.0.1", () => {
                const port = probe.address().port;
                probe.close(() => resolve(port));
            });
        });
        const nothing = await api("POST", "/api/preview/request", { port: idle });
        assert.strictEqual(nothing.status, 502);
        assert.match(nothing.json.error, /nothing is answering/);

        assert.strictEqual((await api("POST", "/api/preview/request", { port: app.port }, { authorization: `Bearer ${SCOPED}` })).status, 403);
    });

    /* keep-alive and upgraded sockets would hold the servers open */
    server.server.closeAllConnections?.();
    app.server.closeAllConnections?.();
    await server.close();
    await new Promise(resolve => app.server.close(resolve));

    removeTempDirs([WORKSPACE, DATA_HOME]);

    const failed = results.filter(ok => !ok).length;

    console.log(`\n${results.length - failed}/${results.length} preview checks passed`);

    process.exit(failed ? 1 : 0);
}


main().catch(error => {
    console.error(error);
    process.exit(1);
});
