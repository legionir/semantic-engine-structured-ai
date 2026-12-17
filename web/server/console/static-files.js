"use strict";

/*
|--------------------------------------------------------------------------
| Static files
|--------------------------------------------------------------------------
|
| Serving web/public, with deep links falling back to index.html.
|
| Every file is sent with nosniff; the page itself also carries a strict
| Content-Security-Policy. The console loads nothing from another origin
| and never evaluates strings, so scripts, styles and connections are
| limited to this origin (CSS icons are data: images). The page's own
| inline scripts are allowed by their sha256, computed from the file as
| it is served, so editing one can never leave a stale hash behind.
|
*/

const core = require("../../../agent");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { sendJson } = require("../Response");
const BasePath = require("../BasePath");
const { COMPRESSIBLE, load, chooseEncoding, compressed, notModified, withModulePreloads, styleBundle, withStyleBundle } = require("./static-cache");

const WEB_ROOT =
    path.resolve(__dirname, "..", "..");

const PUBLIC_DIR =
    path.join(WEB_ROOT, "public");

const MIME = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".mjs": "application/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".ico": "image/x-icon",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".gif": "image/gif",
    ".woff": "font/woff",
    ".woff2": "font/woff2",
    ".txt": "text/plain; charset=utf-8",
    ".map": "application/json; charset=utf-8"
};


function inlineScriptHashes(html) {

    const hashes = [];

    for (const match of html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)) {
        hashes.push(`'sha256-${crypto.createHash("sha256").update(match[1], "utf8").digest("base64")}'`);
    }

    return hashes;
}


/* The desktop shell opts trusted first-party windows into self-only framing
   per response; ordinary pages keep the configured anti-framing policy. */
function contentSecurityPolicy(html, { allowSameOriginFrame = false } = {}) {

    return [
        "default-src 'self'",
        ["script-src 'self'", ...inlineScriptHashes(html)].join(" "),
        "style-src 'self'",
        "img-src 'self' data:",
        "font-src 'self'",
        "connect-src 'self'",
        "object-src 'none'",
        "base-uri 'none'",
        "form-action 'self'",
        `frame-ancestors ${allowSameOriginFrame ? "'self'" : frameAncestors()}`
    ].join("; ");
}


/* plan S8: no other site may frame the console (clickjacking); an
   operator who embeds it lists the allowed origins in the setting */
function frameAncestors() {

    let value = "'none'";

    try {
        value = String(core.config.get("CONSOLE_FRAME_ANCESTORS") || "").trim() || "'none'";
    } catch {
        /* settings not loaded (unit contexts): the strict default */
    }

    return /^[A-Za-z0-9\s'.:*\/-]+$/.test(value) ? value : "'none'";
}


function wellEncodedPath(pathname) {

    try {
        decodeURIComponent(pathname);
        return true;
    } catch {
        return false;
    }
}

async function serveStatic(req, res, pathname, options = {}) {

    let decoded;

    try {
        decoded = decodeURIComponent(pathname);
    } catch {
        sendJson(res, 400, { error: "malformed percent-encoding in request path" });
        return;
    }

    const relative =
        decoded === "/"
            ? "index.html"
            : decoded.replace(/^\/+/, "");

    const target =
        path.resolve(PUBLIC_DIR, relative);

    /* the console page's stylesheets as one response (static-cache.js) */
    const bundle = await styleBundle(PUBLIC_DIR, `/${relative}`);

    if (bundle) {
        sendEntry(req, res, bundle, ".css");
        return;
    }

    if (!target.startsWith(PUBLIC_DIR + path.sep)) {
        sendJson(res, 404, BasePath.notFoundBody(req));
        return;
    }

    let stats;

    try {
        stats = await fs.promises.stat(target);
    } catch {
        sendJson(res, 404, BasePath.notFoundBody(req));
        return;
    }

    if (!stats.isFile()) {
        sendJson(res, 404, BasePath.notFoundBody(req));
        return;
    }

    const ext = path.extname(target).toLowerCase();
    const entry = await load(target, stats);

    if (ext !== ".html") {
        sendEntry(req, res, entry, ext);
        return;
    }

    /* plan U1: HTML is per load (CSP, preloads, the style bundle), so it is never cached */
    const headers = {
        "content-type": MIME[ext],
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
        vary: "Accept-Encoding"
    };

    /* under a proxy sub-path the page links back through it (BasePath.js) */
    const source = withStyleBundle(relative, entry.body.toString("utf8"));
    const page = BasePath.rewriteHtml(await withModulePreloads(PUBLIC_DIR, source), BasePath.of(req));
    headers["content-security-policy"] = contentSecurityPolicy(page, options);

    send(req, res, entry, Buffer.from(page, "utf8"), headers);
}


/* a cached file (or the style bundle): revalidates with its ETag */
function sendEntry(req, res, entry, ext) {

    const headers = {
        "content-type": MIME[ext] || "application/octet-stream",
        "cache-control": "no-cache",
        "x-content-type-options": "nosniff",
        etag: entry.etag
    };

    if (COMPRESSIBLE.has(ext)) headers.vary = "Accept-Encoding";

    if (notModified(req.headers["if-none-match"], entry.etag)) {
        res.writeHead(304, headers);
        res.end();
        return;
    }

    send(req, res, entry, entry.body, headers);
}


function send(req, res, entry, original, headers) {

    let body = original;
    const encoding = headers.vary && body.length > 1024 ? chooseEncoding(req.headers["accept-encoding"]) : null;

    if (encoding) {
        body = compressed(entry, encoding, body);
        headers["content-encoding"] = encoding;
    }

    headers["content-length"] = body.length;

    res.writeHead(200, headers);

    if (req.method === "HEAD") {
        res.end();
        return;
    }

    res.end(body);
}


module.exports = {
    wellEncodedPath,
    serveStatic
};
