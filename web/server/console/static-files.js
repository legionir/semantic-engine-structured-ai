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
const { COMPRESSIBLE, load, chooseEncoding, compressed, notModified, withModulePreloads } = require("./static-cache");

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


function contentSecurityPolicy(html) {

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
        `frame-ancestors ${frameAncestors()}`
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

async function serveStatic(req, res, pathname) {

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
    const html = ext === ".html";
    const compressible = COMPRESSIBLE.has(ext);

    /* plan U1: HTML is per load (CSP, preloads); everything else revalidates */
    const headers = {
        "content-type":
            MIME[ext] ||
            "application/octet-stream",

        "cache-control": html ? "no-store" : "no-cache",

        "x-content-type-options": "nosniff"
    };

    if (!html) headers.etag = entry.etag;
    if (compressible) headers.vary = "Accept-Encoding";

    if (!html && notModified(req.headers["if-none-match"], entry.etag)) {
        res.writeHead(304, headers);
        res.end();
        return;
    }

    let body = entry.body;

    if (html) {
        /* under a proxy sub-path the page links back through it (BasePath.js) */
        const page = BasePath.rewriteHtml(await withModulePreloads(PUBLIC_DIR, body.toString("utf8")), BasePath.of(req));
        headers["content-security-policy"] = contentSecurityPolicy(page);
        body = Buffer.from(page, "utf8");
    }

    const encoding = compressible && body.length > 1024 ? chooseEncoding(req.headers["accept-encoding"]) : null;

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
