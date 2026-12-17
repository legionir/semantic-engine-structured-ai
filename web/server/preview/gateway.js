"use strict";

/*
|--------------------------------------------------------------------------
| Preview: an app on a local port, opened in the browser
|--------------------------------------------------------------------------
|
| Three ways in, all guarded the same way and all limited to PREVIEW_PORTS:
|
|   path       /preview/<port>/…             on the console's own address,
|              for the admin who is signed in to the console. Works with
|              no setup; the app sees X-Forwarded-Prefix and must be built
|              for that base path if it uses absolute URLs (Vite: base).
|   subdomain  <port>.<PREVIEW_DOMAIN>       the app at the root of its own
|              origin, like in development. Needs wildcard DNS to this
|              server (and a wildcard certificate at the reverse proxy);
|              PREVIEW_DOMAIN=localhost:<console port> works locally,
|              because browsers resolve *.localhost to this machine.
|   tunnel     https://….trycloudflare.com   a public address from
|              cloudflared or ngrok (tunnels.js).
|
| A subdomain or a tunnel is opened with a link from the console that
| carries a one-time ticket (tickets.js); the host trades it for its own
| cookie. With PREVIEW_PUBLIC_LINKS on, those two need no sign-in at all —
| anyone with the address can open them.
|--------------------------------------------------------------------------
*/

const http = require("http");

const { createPortPolicy, listening } = require("./ports");
const { COOKIE, LIMITS: TICKET_LIMITS, createTickets } = require("./tickets");
const { createProxy, refuseUpgrade, sendPage } = require("./proxy");
const { createTunnels, PROVIDERS } = require("./tunnels");
const apiTester = require("./api-tester");
const BasePath = require("../BasePath");

const PATH_PREFIX = /^\/preview\/(\d{1,5})(\/.*)?$/;

/* the proxy strips its prefix from the URL the browser sent: under a
   console sub-path that is the URL before BasePath removed it */
const atBase = req => (req.originalUrl ? Object.assign(req, { url: req.originalUrl }) : req);
const AUTH_PATH = "/__preview/auth";


function cookieValue(header, name) {

    for (const part of String(header || "").split(";")) {
        const [key, ...value] = part.trim().split("=");
        if (key === name) return value.join("=");
    }

    return null;
}


/* "https://preview.example.com:8443" | "preview.example.com" → { scheme, hostname, port } */
function parseDomain(raw) {

    const text = String(raw || "").trim().toLowerCase();

    if (!text) return null;

    const match = /^(?:(https?):\/\/)?([a-z0-9.-]+?)(?::(\d{1,5}))?\/?$/.exec(text);

    if (!match || match[2].startsWith(".") || match[2].endsWith(".")) return null;

    return { scheme: match[1] || null, hostname: match[2], port: match[3] || null };
}


function hostnameOf(hostHeader) {
    return String(hostHeader || "").toLowerCase().replace(/:\d+$/, "").replace(/^\[|\]$/g, "");
}


/*
| settings      the runtime settings
| consolePort() the console's own port (never a target)
| trusted(req)  whether X-Forwarded-* of this request can be believed
*/
function createPreview({ settings, consolePort, trusted = () => false, logs = null, spawn, now }) {

    const tickets = createTickets({ now });
    const proxy = createProxy({ now });
    const gateways = new Set();

    const setting = key => settings?.get?.(key);
    const publicLinks = () => setting("PREVIEW_PUBLIC_LINKS") === true;

    /*
    | A path preview is served from the console's own origin, so the app's
    | scripts act with the signed-in admin's session (plan S1). A CSP
    | sandbox would take the origin away, but an opaque origin sends no
    | cookie for ES modules, so every modern dev server would break. Path
    | previews are therefore off unless the operator trusts the apps they
    | run here; subdomains (<port>.localhost works locally) and tunnels
    | are separate origins and stay the default.
    */
    const pathTrusted = () => setting("PREVIEW_PATH_TRUSTED") === true;
    const PATH_OFF = "Path previews run the app with the console's origin and your admin session, so they are off. Use Subdomain (set PREVIEW_DOMAIN; localhost:<console port> works on this machine) or a Tunnel, or set PREVIEW_PATH_TRUSTED for apps you trust.";
    const domain = () => parseDomain(setting("PREVIEW_DOMAIN"));

    const tunnels = createTunnels({ settings, logs, spawn, now, startGateway });

    const allowed = createPortPolicy({
        allowlist: () => setting("PREVIEW_PORTS") || "1024-65535",
        reserved: () => new Set([Number(consolePort()) || 0, ...tunnels.gatewayPorts()])
    });

    function protoOf(req, believeForwarded) {

        if (req.socket?.encrypted) return "https";

        const forwarded = String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim().toLowerCase();

        return believeForwarded && forwarded === "https" ? "https" : "http";
    }

    /* the port a subdomain host stands for, or null when the host is not a preview */
    function subdomainPort(hostHeader) {

        const base = domain();

        if (!base) return null;

        const host = hostnameOf(hostHeader);
        const suffix = `.${base.hostname}`;

        if (!host.endsWith(suffix)) return null;

        const label = host.slice(0, -suffix.length);

        return /^\d{1,5}$/.test(label) ? Number(label) : null;
    }

    function setSession(res, scope, proto) {

        const attributes = ["HttpOnly", "SameSite=Lax", "Path=/", `Max-Age=${Math.floor(TICKET_LIMITS.sessionMs / 1000)}`];

        if (proto === "https") attributes.push("Secure");

        res.setHeader("set-cookie", `${COOKIE}=${tickets.session(scope)}; ${attributes.join("; ")}`);
    }

    /*
    | A request to a subdomain or a tunnel gateway: the ticket exchange,
    | the sign-in check, then the app.
    */
    async function serveScoped(req, res, { scope, port, proto }) {

        const url = new URL(req.url || "/", "http://preview.invalid");

        if (url.pathname === AUTH_PATH) {

            if (tickets.redeem(url.searchParams.get("ticket")) !== scope) {
                sendPage(res, 403, "This preview link has expired", "A preview link works once and for one minute. Open the preview again from the console (Preview).");
                return;
            }

            const next = url.searchParams.get("next") || "/";

            setSession(res, scope, proto);
            res.writeHead(302, { location: next.startsWith("/") && !next.startsWith("//") ? next : "/", "cache-control": "no-store" });
            res.end();
            return;
        }

        if (!publicLinks() && !tickets.verify(cookieValue(req.headers.cookie, COOKIE), scope)) {
            sendPage(res, 401, "Sign in from the console", "This preview is private. Open it from the console (Preview → Open), which signs this browser in for 12 hours.");
            return;
        }

        const check = allowed(port);

        if (!check.ok) {
            sendPage(res, 403, "This port is not open for previews", check.error);
            return;
        }

        await proxy.forward(req, res, { port, proto });
    }

    function upgradeScoped(req, socket, head, { scope, port, proto }) {

        if (!publicLinks() && !tickets.verify(cookieValue(req.headers.cookie, COOKIE), scope)) {
            refuseUpgrade(socket, 401, "Unauthorized");
            return;
        }

        if (!allowed(port).ok) {
            refuseUpgrade(socket, 403, "Forbidden");
            return;
        }

        void proxy.forwardUpgrade(req, socket, head, { port, proto });
    }

    /* the loopback server a tunnel publishes */
    function startGateway(scope, port, signal) {

        const sockets = new Set();
        const server = http.createServer((req, res) => {
            void serveScoped(req, res, { scope, port, proto: protoOf(req, true) }).catch(() => sendPage(res, 502, "Preview failed", "The preview could not be served."));
        });

        server.on("upgrade", (req, socket, head) => upgradeScoped(req, socket, head, { scope, port, proto: protoOf(req, true) }));
        server.on("connection", socket => {
            sockets.add(socket);
            socket.on("close", () => sockets.delete(socket));
        });

        return new Promise((resolve, reject) => {

            server.once("error", reject);
            const closedEarly = () => reject(signal?.reason || new Error("tunnel gateway closed during startup"));
            server.once("close", closedEarly);
            server.listen({ port: 0, host: "127.0.0.1", signal }, () => {
                server.off("close", closedEarly);

                const gateway = {
                    port: server.address().port,
                    close() {
                        gateways.delete(gateway);
                        server.close();
                        sockets.forEach(socket => socket.destroy());
                    }
                };

                gateways.add(gateway);
                resolve(gateway);
            });
        });
    }

    return {

        PATH_PREFIX,

        isPreviewHost: req => subdomainPort(req.headers.host) !== null,

        /* <port>.<PREVIEW_DOMAIN> on the console's own server */
        async serveHost(req, res) {
            const port = subdomainPort(req.headers.host);
            await serveScoped(req, res, { scope: `sub:${port}`, port, proto: protoOf(req, trusted(req)) });
        },

        upgradeHost(req, socket, head) {
            const port = subdomainPort(req.headers.host);
            upgradeScoped(req, socket, head, { scope: `sub:${port}`, port, proto: protoOf(req, trusted(req)) });
        },

        /* /preview/<port>/… — `admin` says whether the request is signed in to the console as admin */
        async servePath(req, res, { admin }) {

            const [, portText, rest] = PATH_PREFIX.exec(new URL(req.url || "/", "http://x").pathname);
            const port = Number(portText);

            if (!pathTrusted()) {
                sendPage(res, 403, "Path previews are off", PATH_OFF);
                return;
            }

            if (!admin) {
                sendPage(res, 401, "Sign in to the console", "Path previews are for the console's admin. Sign in to the console in this browser, then open the preview again.");
                return;
            }

            if (rest === undefined) {
                const query = (req.url || "").split("?")[1];
                res.writeHead(301, { location: `${BasePath.of(req)}/preview/${port}/${query ? `?${query}` : ""}` });
                res.end();
                return;
            }

            const check = allowed(port);

            if (!check.ok) {
                sendPage(res, 403, "This port is not open for previews", check.error);
                return;
            }

            await proxy.forward(atBase(req), res, { port, prefix: `${BasePath.of(req)}/preview/${port}`, proto: protoOf(req, trusted(req)) });
        },

        upgradePath(req, socket, head, { admin }) {

            const match = PATH_PREFIX.exec(new URL(req.url || "/", "http://x").pathname);
            const port = Number(match[1]);

            if (!pathTrusted()) return refuseUpgrade(socket, 403, "Forbidden");
            if (!admin) return refuseUpgrade(socket, 401, "Unauthorized");
            if (!allowed(port).ok) return refuseUpgrade(socket, 403, "Forbidden");

            void proxy.forwardUpgrade(atBase(req), socket, head, { port, prefix: `${BasePath.of(req)}/preview/${port}`, proto: protoOf(req, trusted(req)) });
        },

        /* what the Preview dialog shows */
        async overview() {

            const found = await listening();
            const base = domain();

            return {
                path: pathTrusted(),
                subdomain: base ? { domain: setting("PREVIEW_DOMAIN"), example: `<port>.${base.hostname}${base.port ? `:${base.port}` : ""}` } : null,
                public_links: publicLinks(),
                provider: setting("PREVIEW_TUNNEL_PROVIDER") || "cloudflared",
                providers: Object.keys(PROVIDERS),
                ports_setting: setting("PREVIEW_PORTS") || "1024-65535",
                detected: found.detected,
                ports: found.ports.map(entry => {
                    const check = allowed(entry.port);
                    return { ...entry, allowed: check.ok, reason: check.ok ? null : check.error };
                }),
                tunnels: tunnels.list()
            };
        },

        /*
        | A link that opens a port: kind "path" | "subdomain" | "tunnel".
        | → { url, public_url } (url carries the one-time ticket)
        */
        link({ port, kind, tunnelId, req }) {

            const check = allowed(port);

            if (kind !== "tunnel" && !check.ok) throw Object.assign(new Error(check.error), { status: 403 });

            if (kind === "path") {
                if (!pathTrusted()) throw Object.assign(new Error(PATH_OFF), { status: 409 });
                return { url: `${BasePath.of(req)}/preview/${check.port}/`, public_url: null };
            }

            if (kind === "subdomain") {

                const base = domain();

                if (!base) throw Object.assign(new Error("set PREVIEW_DOMAIN to use subdomain previews"), { status: 409 });

                const scheme = base.scheme || protoOf(req, trusted(req));
                const origin = `${scheme}://${check.port}.${base.hostname}${base.port ? `:${base.port}` : ""}`;

                return { url: `${origin}${AUTH_PATH}?ticket=${encodeURIComponent(tickets.issue(`sub:${check.port}`))}`, public_url: `${origin}/` };
            }

            if (kind === "tunnel") {

                const tunnel = tunnels.get(String(tunnelId || ""));

                if (!tunnel || tunnel.status !== "running") throw Object.assign(new Error("that tunnel is not running"), { status: 409 });

                return { url: `${tunnel.url}${AUTH_PATH}?ticket=${encodeURIComponent(tickets.issue(`tun:${tunnel.id}`))}`, public_url: `${tunnel.url}/` };
            }

            throw Object.assign(new Error("kind must be path, subdomain or tunnel"), { status: 400 });
        },

        async startTunnel(port, provider, options) {

            const check = allowed(port);

            if (!check.ok) throw Object.assign(new Error(check.error), { status: 403 });

            return tunnels.start(check.port, provider || setting("PREVIEW_TUNNEL_PROVIDER") || "cloudflared", options);
        },

        stopTunnel: id => tunnels.stop(id),

        async request(port, input) {

            const check = allowed(port);

            if (!check.ok) throw Object.assign(new Error(check.error), { status: 403 });

            return apiTester.send(check.port, input, { target: proxy.target, now });
        },

        close() {
            tunnels.closeAll();
            [...gateways].forEach(gateway => gateway.close());
        }
    };
}


module.exports = { AUTH_PATH, PATH_PREFIX, createPreview, parseDomain };
