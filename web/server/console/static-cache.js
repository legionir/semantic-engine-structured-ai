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
|     parallel instead of one level at a time.
|--------------------------------------------------------------------------
*/

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");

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
                ? zlib.brotliCompressSync(body, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11 } })
                : zlib.gzipSync(body, { level: 9 })
        );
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
async function moduleGraph(publicDir, entryUrl) {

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
            continue;
        }

        seen.add(url);

        for (const specifier of staticImports(entry.body.toString("utf8"))) {
            if (!/^\.{0,2}\//.test(specifier)) continue;
            queue.push(new URL(specifier, `http://x${url}`).pathname);
        }
    }

    return [...seen];
}


/* the page with modulepreload links for its entry's import graph */
async function withModulePreloads(publicDir, html) {

    const gate = /<script\s+src="\/auth-gate\.js"(?:\s+data-entry="([^"]+)")?/.exec(html);

    if (!gate) return html;

    const graph = await moduleGraph(publicDir, gate[1] || "/app/main.js");

    if (graph.length === 0) return html;

    const links = graph.map(url => `<link rel="modulepreload" href="${url}">`).join("\n");

    return html.replace("</head>", `${links}\n</head>`);
}


module.exports = { COMPRESSIBLE, load, chooseEncoding, compressed, notModified, staticImports, moduleGraph, withModulePreloads };
