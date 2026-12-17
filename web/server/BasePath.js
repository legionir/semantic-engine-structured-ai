"use strict";

/*
|--------------------------------------------------------------------------
| Serving the console under a sub-path
|--------------------------------------------------------------------------
|
| Behind a reverse proxy that forwards a path unchanged, e.g.
|
|   location /ai { proxy_pass http://127.0.0.1:7791; }
|
| the console receives /ai, /ai/api/state, ... CONSOLE_BASE_PATH=/ai makes
| it remove that prefix on the way in, so every route is matched as
| usual, and remember it on the request (req.basePath) for the way out:
|
|   - pages get <meta name="base-path"> and their own /... links
|     prefixed; web/public/base-path.js prefixes what the scripts fetch,
|     open and navigate to;
|   - redirects and addresses the server hands out (preview links, the
|     MCP endpoint, the OAuth callback) carry the prefix.
|
| A proxy that removes the prefix itself instead,
|
|   location /ai/ { proxy_pass http://127.0.0.1:7791/;
|                   proxy_set_header X-Forwarded-Prefix /ai; }
|
| says so with X-Forwarded-Prefix; it counts only when it names the
| configured base path, so a client cannot move anyone's links.
|
| A request without either (the console opened directly on its port) is
| served exactly as before, without the prefix.
|--------------------------------------------------------------------------
*/

const core = require("../../agent");

/* first segments the console itself uses: a base path cannot be one */
const RESERVED = new Set(["api", "auth", "app", "home", "desktop", "desktop.html", "console", "projects", "preview", "styles", "vendor", "mcp"]);


/* "/ai" from "ai", "/ai/", " /ai " ...; "" when unset or not a plain path */
function normalize(value) {

    const text = String(value || "").trim().replace(/\/+$/, "");

    if (!text) return "";

    const path = text.startsWith("/") ? text : `/${text}`;

    if (!/^(\/[A-Za-z0-9._~-]+)+$/.test(path) || path.split("/").includes("..")) return "";
    if (RESERVED.has(path.split("/")[1].toLowerCase())) return "";

    return path;
}


function configured() {

    try {
        return normalize(core.config.get("CONSOLE_BASE_PATH"));
    } catch {
        return ""; /* settings not loaded (unit contexts): the root */
    }
}


/* removes the base path from req.url when the request carries it */
function strip(req, base = configured()) {

    req.basePath = "";

    const url = String(req.url || "/");

    if (!base) return req;

    if (!(url === base || url.startsWith(`${base}/`) || url.startsWith(`${base}?`))) {
        /* the proxy removed the prefix and says which: the public URL is base + url */
        const forwarded = req.headers && req.headers["x-forwarded-prefix"];
        if (forwarded && normalize(String(forwarded).split(",")[0]) === base) {
            req.originalUrl = `${base}${url.startsWith("/") ? url : `/${url}`}`;
            req.basePath = base;
        }
        return req;
    }

    const rest = url.slice(base.length);

    req.originalUrl = url;
    req.url = rest.startsWith("/") ? rest : `/${rest}`;
    req.basePath = base;

    return req;
}


/* the prefix this request came through ("" when none) */
function of(req) {

    return (req && req.basePath) || "";
}


/* a page served under the base path: the marker for base-path.js, which
   loads first, and the page's own root-relative links prefixed */
function rewriteHtml(html, base) {

    if (!base) return html;

    const head = `<meta name="base-path" content="${base}">\n<script src="${base}/base-path.js"></script>`;

    const anchor = /<meta charset="[^"]*">/i.test(html) ? /<meta charset="[^"]*">/i : /<head>/i;

    return html
        /* the gate's default entry (/app/main.js) is named, so it loads through the prefix too */
        .replace(/<script src="\/auth-gate\.js"><\/script>/, '<script src="/auth-gate.js" data-entry="/app/main.js"></script>')
        .replace(/\b(href|src|data-entry)="\/(?!\/)/g, `$1="${base}/`)
        .replace(anchor, match => `${match}\n${head}`);
}


/* a 404 for a page under an unknown prefix of a proxied request names the fix */
function notFoundBody(req) {

    const proxied = Boolean(req && req.headers && (req.headers["x-forwarded-for"] || req.headers["x-forwarded-host"]));
    const first = String((req && req.url) || "/").split(/[/?#]/)[1] || "";

    if (!proxied || of(req) || !first || RESERVED.has(first)) return { error: "not found" };

    return {
        error: "not found",
        hint: `If the console is published under /${first} by a reverse proxy, set CONSOLE_BASE_PATH=/${first} (Settings, or .env and a restart).`
    };
}


module.exports = { normalize, configured, strip, of, rewriteHtml, notFoundBody, RESERVED };
