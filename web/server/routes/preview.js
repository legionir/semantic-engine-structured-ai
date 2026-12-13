"use strict";

/*
|--------------------------------------------------------------------------
| Preview routes (admin)
|--------------------------------------------------------------------------
|
|   GET    /api/preview                  listening ports, modes, tunnels
|   POST   /api/preview/links            {port, kind, tunnel_id} → {url, public_url}
|   POST   /api/preview/tunnels          {port, provider} → the tunnel (starting)
|   DELETE /api/preview/tunnels/:id      stop it (or dismiss a failed one)
|   POST   /api/preview/request          the API test panel: one request to a port
|
| Opening a local port is a console-wide power, so every route needs the
| admin token. The proxying itself (/preview/<port>/, subdomains, tunnel
| gateways) is in ../preview/gateway.js.
*/

const { readBody } = require("../RequestBody");
const { sendJson } = require("../Response");

const TUNNEL_PATH = /^\/api\/preview\/tunnels\/([a-f0-9]{12})$/;
const BODY_LIMIT = Object.freeze({ small: 16_000, request: 1_200_000 });


async function jsonBody(req, maxBytes) {

    try {
        const body = await readBody(req, { maxBytes });
        return body && typeof body === "object" && !Array.isArray(body) ? body : {};
    } catch (error) {
        throw Object.assign(new Error(error.message), { status: /too large/.test(error.message) ? 413 : 400 });
    }
}


async function previewRoutes(ctx, request) {

    const { pathname, req, requireAdmin, res } = request;

    if (!pathname.startsWith("/api/preview")) return false;

    const preview = ctx.preview;

    if (pathname === "/api/preview" && req.method === "GET") {

        if (requireAdmin()) return true;

        sendJson(res, 200, await preview.overview());
        return true;
    }

    if (pathname === "/api/preview/links" && req.method === "POST") {

        if (requireAdmin()) return true;

        const body = await jsonBody(req, BODY_LIMIT.small);

        sendJson(res, 200, preview.link({ port: body.port, kind: body.kind, tunnelId: body.tunnel_id, req }));
        return true;
    }

    if (pathname === "/api/preview/tunnels" && req.method === "POST") {

        if (requireAdmin()) return true;

        const body = await jsonBody(req, BODY_LIMIT.small);

        const abort = new AbortController();
        const closed = () => { if (!res.writableFinished) abort.abort(); };
        res.once("close", closed);
        try {
            if (res.destroyed) return true;
            const tunnel = await preview.startTunnel(body.port, body.provider, { signal: abort.signal });
            if (!abort.signal.aborted) sendJson(res, 202, { tunnel });
        } finally {
            res.off("close", closed);
        }
        return true;
    }

    const tunnelMatch = TUNNEL_PATH.exec(pathname);

    if (tunnelMatch && req.method === "DELETE") {

        if (requireAdmin()) return true;

        if (!preview.stopTunnel(tunnelMatch[1])) {
            sendJson(res, 404, { error: "no such tunnel" });
            return true;
        }

        sendJson(res, 200, { stopped: tunnelMatch[1] });
        return true;
    }

    if (pathname === "/api/preview/request" && req.method === "POST") {

        if (requireAdmin()) return true;

        const body = await jsonBody(req, BODY_LIMIT.request);

        sendJson(res, 200, await preview.request(body.port, body));
        return true;
    }

    return false;
}


module.exports = previewRoutes;
