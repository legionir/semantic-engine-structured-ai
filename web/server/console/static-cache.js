"use strict";

/*
|--------------------------------------------------------------------------
| Static file cache, validators, compression and module preloads (plan U1)
|--------------------------------------------------------------------------
|
| The console is about a hundred small ES modules. Sent with no-store and
| uncompressed, every page load moved all of them again (1.3 MB). Now:
|
|   - each file is read once and kept in memory with its sha1 ETag, until
|     its mtime or size changes (an edit shows up on the next request);
|   - scripts and styles are sent with cache-control: no-cache, so the
|     browser revalidates with If-None-Match and gets a 304 (no body) when
|     nothing changed; HTML stays no-store (its CSP is computed per load);
|   - text types are compressed (brotli when accepted, else gzip) once per
|     file version, with Vary: Accept-Encoding;
|   - an HTML page gets <link rel="modulepreload"> for every module its
|     entry imports statically, so the browser fetches the import graph in
|     parallel instead of one level at a time;
|   - the console page's stylesheets are sent as one response
|     (styleBundle below): the page links /styles/bundle/console.css, the
|     source files stay separate on disk and are concatenated in the
|     page's own order, cached with an ETag like any other file.
|--------------------------------------------------------------------------
*/

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const assetMemo = require("./asset-memo");

const COMPRESSIBLE = new Set([".html", ".css", ".js", ".mjs", ".json", ".svg", ".txt", ".map"]);

/* path -> { mtimeMs, size, body, etag, encoded: Map(encoding -> Buffer) } */
const files = new Map();


async function load(target, stats) {

    const cached = files.get(target);

    if (cached && cached.mtimeMs === stats.mtimeMs && cached.size === stats.size) {
        return cached;
    }

    const body = await fs.promises.readFile(target);
    const entry = {
        target,
        mtimeMs: stats.mtimeMs,
        size: stats.size,
        body,
        etag: `"${crypto.createHash("sha1").update(body).digest("base64url")}"`,
        encoded: new Map()
    };

    files.set(target, entry);

    return entry;
}


/* the encoding to send, from Accept-Encoding: br, else gzip, else none */
function chooseEncoding(acceptEncoding) {

    const accepted = String(acceptEncoding || "").toLowerCase().split(",").map(part => part.trim());
    const allows = name => accepted.some(part => part.split(";")[0].trim() === name && !/;\s*q=0(\.0*)?$/.test(part));

    if (allows("br")) return "br";
    if (allows("gzip")) return "gzip";
    return null;
}


function compressed(entry, encoding, body = entry.body) {

    /* an HTML body is rewritten per request (preloads), so it is not cached */
    if (body !== entry.body) {
        return encoding === "br"
            ? zlib.brotliCompressSync(body, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 } })
            : zlib.gzipSync(body, { level: 6 });
    }

    if (!entry.encoded.has(encoding)) {
        entry.encoded.set(
            encoding,
            encoding === "br"
                ? zlib.brotliCompressSync(body, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 } })
                : zlib.gzipSync(body, { level: 9 })
        );
        /* Brotli 11 on the request path blocked the event loop for about
           two seconds over a cold first page load (~200 files). The first
           response uses quality 5 (~30x faster, ~10% larger); quality 11
           is computed off the event loop and replaces it for later loads.
           Same bytes either way, so the ETag is unchanged. */
        if (encoding === "br") {
            zlib.brotliCompress(body, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11 } }, (error, best) => {
                if (!error && files.get(entry.target) === entry) entry.encoded.set("br", best);
            });
        }
    }

    return entry.encoded.get(encoding);
}


/* If-None-Match: a list of tags or *; weak tags compare by value */
function notModified(ifNoneMatch, etag) {

    if (!ifNoneMatch) return false;

    const tags = String(ifNoneMatch).split(",").map(tag => tag.trim().replace(/^W\//, ""));

    return tags.includes("*") || tags.includes(etag);
}


/* the static imports of one module (import … from, import "…", export … from) */
function staticImports(source) {

    const found = [];
    const pattern = /(?:^|[;\n}])\s*(?:import|export)\s+(?:[\w*{}\s,$]+?\s+from\s+)?["']([^"']+)["']/g;

    for (let match; (match = pattern.exec(source)) !== null;) {
        found.push(match[1]);
    }

    return found;
}


/*
| Every module the entry imports statically, as URL paths, in breadth-first
| order. Only paths inside the public folder are followed.
*/
async function buildModuleGraph(publicDir, entryUrl, incomplete = () => {}) {

    const seen = new Set();
    const queue = [entryUrl];

    while (queue.length > 0 && seen.size < 400) {

        const url = queue.shift();
        if (seen.has(url)) continue;

        const target = path.resolve(publicDir, url.replace(/^\/+/, ""));
        if (!target.startsWith(publicDir + path.sep)) continue;

        let entry;
        try {
            entry = await load(target, await fs.promises.stat(target));
        } catch {
            incomplete();
            continue;
        }

        seen.add(url);

        entry.imports ||= staticImports(entry.body.toString("utf8"));
        for (const specifier of entry.imports) {
            if (!/^\.{0,2}\//.test(specifier)) continue;
            queue.push(new URL(specifier, `http://x${url}`).pathname);
        }
    }

    return [...seen];
}


const moduleGraph = assetMemo(buildModuleGraph);


/* the page with modulepreload links for its entry's import graph */
async function withModulePreloads(publicDir, html) {

    const gate = /<script\s+src="\/auth-gate\.js"(?:\s+data-entry="([^"]+)")?/.exec(html);

    if (!gate) return html;

    const graph = await moduleGraph(publicDir, gate[1] || "/app/main.js");

    if (graph.length === 0) return html;

    const links = graph.map(url => `<link rel="modulepreload" href="${url}" fetchpriority="low">`).join("\n");

    /* Right after the gate, not in <head>: on a slow link a hundred module
       preloads in the head share the six HTTP/1.1 connections with the
       stylesheets and the gate itself, and the page stays hidden
       (auth-pending) until the gate has run. Listed after it, they still
       load in parallel, but behind what the first paint needs. */
    const close = html.indexOf("</script>", gate.index);

    if (close < 0) return html.replace("</head>", `${links}\n</head>`);

    const at = close + "</script>".length;

    return `${html.slice(0, at)}\n${links}${html.slice(at)}`;
}


/*
| One stylesheet for a page (console load optimisation). Over HTTP/1.1 the
| console's 38 stylesheets took six or seven request rounds before the
| first paint. The page's HTML stays the source of truth: its
| <link rel="stylesheet" href="/..."> tags are read from the file, and the
| page is served with one link to the bundle in their place. The bundle is
| the files in the same order (so the cascade is unchanged), each url()
| rewritten relative to the bundle's folder (so a proxy sub-path still
| works). Development checks changes; in production the release process is
| the generation boundary.
*/
function bundlePath(name) {

    return `/styles/bundle/${name}.css`;
}


/* the pages served with a bundle: page file -> bundle name */
function bundledPages() {

    return { "index.html": "console" };
}


function stylesheetLinks(html) {

    return [...html.matchAll(/<link rel="stylesheet" href="(\/[^"?#]+\.css)">\n?/g)];
}


function rebaseUrls(css, sourceUrl, bundleUrl) {

    return css.replace(/url\(\s*(["']?)([^"')]+)\1\s*\)/g, (whole, quote, ref) => {
        if (/^(?:data:|[a-z]+:|\/|#)/i.test(ref)) return whole;
        const absolute = new URL(ref, `http://x${sourceUrl}`).pathname;
        const relative = path.posix.relative(path.posix.dirname(bundleUrl), absolute);
        return `url(${quote}${relative}${quote})`;
    });
}


/* the bundle for /styles/bundle/<name>.css, or null when it is not one */
async function buildStyleBundle(publicDir, pathname) {

    const page = Object.entries(bundledPages()).find(([, name]) => bundlePath(name) === pathname);
    if (!page) return null;

    const pageFile = path.join(publicDir, page[0]);
    const html = await load(pageFile, await fs.promises.stat(pageFile));
    const sources = stylesheetLinks(html.body.toString("utf8")).map(match => match[1]);
    const parts = [];
    const versions = [html.etag];

    for (const url of sources) {
        const target = path.resolve(publicDir, url.replace(/^\/+/, ""));
        if (!target.startsWith(publicDir + path.sep)) continue;
        const entry = await load(target, await fs.promises.stat(target));
        versions.push(entry.etag);
        parts.push({ url, entry });
    }

    const key = `bundle:${publicDir}:${pathname}`;
    const version = versions.join(",");
    const cached = files.get(key);

    if (cached && cached.version === version) return cached;

    const body = Buffer.from(parts.map(({ url, entry }) =>
        `/* ${url} */\n${rebaseUrls(entry.body.toString("utf8"), url, pathname)}\n`).join("\n"), "utf8");
    const entry = { target: key, version, sources, body, etag: `"${crypto.createHash("sha1").update(body).digest("base64url")}"`, encoded: new Map() };

    files.set(key, entry);

    return entry;
}


const cachedStyleBundle = assetMemo(buildStyleBundle);
function styleBundle(publicDir, pathname, options) {
    if (pathname !== bundlePath("console")) return null;
    return cachedStyleBundle(publicDir, pathname, options);
}


/* the page with its stylesheet links replaced by the one bundle link */
function withStyleBundle(pageFile, html) {

    const name = bundledPages()[pageFile];
    const links = name ? stylesheetLinks(html) : [];

    if (links.length < 2) return html;

    let first = true;

    return html.replace(/<link rel="stylesheet" href="(\/[^"?#]+\.css)">\n?/g, () => {
        if (!first) return "";
        first = false;
        return `<link rel="stylesheet" href="${bundlePath(name)}">\n`;
    });
}


module.exports = { COMPRESSIBLE, load, chooseEncoding, compressed, notModified, staticImports, moduleGraph, withModulePreloads, bundlePath, styleBundle, withStyleBundle, rebaseUrls };
