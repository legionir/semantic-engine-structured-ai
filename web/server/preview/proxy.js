"use strict";

/*
|--------------------------------------------------------------------------
| Preview: the reverse proxy to a local port
|--------------------------------------------------------------------------
|
| Plain HTTP and WebSocket upgrades (a dev server's hot reload) go to the
| app on 127.0.0.1 — or ::1, for a server bound to "localhost" that only
| listens on IPv6. Nothing else is ever a target.
|
| What the app receives:
|   Host               localhost:<port>, which dev servers accept by default
|   X-Forwarded-Host   the address the browser used
|   X-Forwarded-Proto  http or https
|   X-Forwarded-Prefix /preview/<port> in path mode (the prefix is removed)
| The console's credentials never reach it: its cookies, the preview
| cookie and the x-console-* headers are taken out.
|
| On the way back a redirect to localhost:<port> or to an absolute path
| is turned into the preview's address, and in path mode a cookie's
| Path=/ becomes the prefix, so an app cannot set cookies on the console.
|--------------------------------------------------------------------------
*/

const http = require("http");
const net = require("net");

const LIMITS = Object.freeze({ probeMs: 1500, targetCacheMs: 5000 });

const HOP_BY_HOP = new Set([
    "connection",
    "keep-alive",
    "proxy-connection",
    "proxy-authenticate",
    "proxy-authorization",
    "te",
    "trailer",
    "transfer-encoding",
    "upgrade"
]);

const PRIVATE_HEADERS = new Set(["x-console-token", "x-console-session"]);
const PRIVATE_COOKIES = new Set(["structured_ai_console", "structured_ai_console_password", "structured_ai_preview"]);


function withoutPrivateCookies(header) {

    const kept = String(header || "")
        .split(";")
        .map(part => part.trim())
        .filter(part => part && !PRIVATE_COOKIES.has(part.split("=")[0].trim()));

    return kept.length > 0 ? kept.join("; ") : null;
}


function forwardedFor(req) {

    const previous = req.headers["x-forwarded-for"];
    const address = req.socket?.remoteAddress || "";

    return previous ? `${previous}, ${address}` : address;
}


function upstreamHeaders(req, { port, prefix, proto, upgrade = false }) {

    const headers = {};

    for (const [name, value] of Object.entries(req.headers)) {
        if (name === "host" || HOP_BY_HOP.has(name) || PRIVATE_HEADERS.has(name)) continue;
        headers[name] = value;
    }

    const cookie = withoutPrivateCookies(req.headers.cookie);

    if (cookie) headers.cookie = cookie;
    else delete headers.cookie;

    headers.host = `localhost:${port}`;
    headers["x-forwarded-host"] = req.headers.host || "";
    headers["x-forwarded-proto"] = proto;
    headers["x-forwarded-for"] = forwardedFor(req);

    if (prefix) headers["x-forwarded-prefix"] = prefix;

    if (upgrade) {
        headers.connection = "Upgrade";
        headers.upgrade = req.headers.upgrade;
    }

    return headers;
}


/* "/preview/3000/a?b" with prefix "/preview/3000" → "/a?b" */
function upstreamPath(rawUrl, prefix) {

    const value = String(rawUrl || "/");

    if (!prefix) return value.startsWith("/") ? value : `/${value}`;

    const rest = value.slice(prefix.length);

    return rest.startsWith("/") ? rest : `/${rest}`;
}


function rewriteLocation(location, { port, prefix }) {

    let value = String(location);

    const local = new RegExp(`^https?://(localhost|127\\.0\\.0\\.1|\\[::1\\]):${port}(?=/|$)`, "i");

    if (local.test(value)) value = value.replace(local, "") || "/";

    if (prefix && value.startsWith("/") && !value.startsWith("//") && !value.startsWith(`${prefix}/`)) {
        value = `${prefix}${value}`;
    }

    return value;
}


function rewriteCookie(cookie, prefix) {

    if (!prefix) return cookie;

    const parts = String(cookie).split(";");
    let hasPath = false;

    const rewritten = parts.map((part, index) => {
        if (index === 0) return part;
        const match = /^\s*path\s*=\s*(.*)$/i.exec(part);
        if (!match) return part;
        hasPath = true;
        const original = match[1].trim();
        const inside = original.startsWith(prefix) ? original : `${prefix}${original.startsWith("/") ? original : `/${original}`}`;
        return ` Path=${inside.replace(/\/$/, "") || prefix}`;
    });

    if (!hasPath) rewritten.push(` Path=${prefix}`);

    return rewritten.join(";");
}


function responseHeaders(upstream, options) {

    const headers = {};

    for (const [name, value] of Object.entries(upstream.headers)) {
        if (HOP_BY_HOP.has(name)) continue;
        headers[name] = value;
    }

    if (headers.location) headers.location = rewriteLocation(headers.location, options);

    if (headers["set-cookie"]) {
        headers["set-cookie"] = [].concat(headers["set-cookie"]).map(cookie => rewriteCookie(cookie, options.prefix));
    }

    return headers;
}


function escapeHtml(text) {
    return String(text).replace(/[&<>"']/g, char => `&#${char.charCodeAt(0)};`);
}


/* a short page for a person, since previews are opened in a browser tab */
function sendPage(res, status, title, message) {

    if (res.headersSent) {
        res.destroy();
        return;
    }

    const body =
        `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">` +
        `<title>${escapeHtml(title)}</title></head>` +
        `<body style="font:15px/1.5 system-ui,sans-serif;max-width:560px;margin:15vh auto;padding:0 20px;color:#1d2433">` +
        `<h1 style="font-size:20px">${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p></body></html>`;

    res.writeHead(status, {
        "content-type": "text/html; charset=utf-8",
        "content-length": Buffer.byteLength(body),
        "cache-control": "no-store",
        "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'"
    });
    res.end(body);
}


function createProxy({ now = () => Date.now() } = {}) {

    const targets = new Map();

    function probe(host, port) {

        return new Promise(resolve => {

            const socket = net.connect({ host, port });
            const done = ok => {
                socket.destroy();
                resolve(ok);
            };

            socket.setTimeout(LIMITS.probeMs, () => done(false));
            socket.once("connect", () => done(true));
            socket.once("error", () => done(false));
        });
    }

    /* the loopback address the port answers on, or null when nothing listens */
    async function target(port) {

        const cached = targets.get(port);

        if (cached && now() - cached.at < LIMITS.targetCacheMs) return cached.host;

        for (const host of ["127.0.0.1", "::1"]) {
            if (await probe(host, port)) {
                targets.set(port, { host, at: now() });
                return host;
            }
        }

        targets.delete(port);

        return null;
    }

    function unavailable(res, port) {
        sendPage(res, 502, `Nothing is answering on port ${port}`, `Start the app (or check its port), then reload this page.`);
    }

    async function forward(req, res, { port, prefix = "", proto = "http" }) {

        const host = await target(port);

        if (!host) {
            unavailable(res, port);
            return;
        }

        const options = { port, prefix };

        const upstream = http.request(
            {
                host,
                port,
                method: req.method,
                path: upstreamPath(req.url, prefix),
                headers: upstreamHeaders(req, { port, prefix, proto })
            },
            reply => {
                res.writeHead(reply.statusCode || 502, reply.statusMessage, responseHeaders(reply, options));
                reply.pipe(res);
                reply.on("error", () => res.destroy());
            }
        );

        upstream.on("error", () => {
            targets.delete(port);
            unavailable(res, port);
        });

        res.on("close", () => {
            if (!res.writableFinished) upstream.destroy();
        });

        req.pipe(upstream);
    }

    async function forwardUpgrade(req, socket, head, { port, prefix = "", proto = "http" }) {

        const host = await target(port);

        if (!host) {
            refuseUpgrade(socket, 502, "Bad Gateway");
            return;
        }

        const upstream = net.connect({ host, port });

        upstream.once("connect", () => {

            const headers = upstreamHeaders(req, { port, prefix, proto, upgrade: true });
            const lines = [`${req.method} ${upstreamPath(req.url, prefix)} HTTP/1.1`];

            for (const [name, value] of Object.entries(headers)) {
                for (const item of [].concat(value)) lines.push(`${name}: ${item}`);
            }

            upstream.write(`${lines.join("\r\n")}\r\n\r\n`);

            if (head && head.length > 0) upstream.write(head);

            upstream.pipe(socket);
            socket.pipe(upstream);
        });

        upstream.on("error", () => socket.destroy());
        socket.on("error", () => upstream.destroy());
        socket.on("close", () => upstream.destroy());
    }

    return { forward, forwardUpgrade, target, unavailable };
}


function refuseUpgrade(socket, status, text) {

    try {
        socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    } catch {
        socket.destroy();
    }
}


module.exports = {
    LIMITS,
    createProxy,
    refuseUpgrade,
    rewriteCookie,
    rewriteLocation,
    sendPage,
    upstreamHeaders,
    upstreamPath,
    withoutPrivateCookies
};
