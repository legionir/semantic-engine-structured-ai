"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { checkAsset, sha256 } = require("./Assets");
const { modes, checkManifest, checkTokens, invalid } = require("./Schema");

const limits = Object.freeze({ files: 64, bundle: 16 * 1024 * 1024, manifest: 16 * 1024, tokens: 16 * 1024, css: 128 * 1024, notice: 64 * 1024 });
const fileName = /^(?:manifest\.json|tokens\.json|compiled\/theme\.css|assets\/[a-z][a-z0-9-]{0,63}\.(?:png|woff2)|LICENSES\/[A-Za-z0-9][A-Za-z0-9._-]{0,63}\.txt)$(?![\s\S])/;
const deviceName = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])\./i;
const allowedFile = name => fileName.test(name) && !deviceName.test(name.slice(name.lastIndexOf("/") + 1));
const limitFor = name => name === "manifest.json" ? limits.manifest : name === "tokens.json" ? limits.tokens :
    name.startsWith("LICENSES/") ? limits.notice : name === "compiled/theme.css" ? limits.css : 4 * 1024 * 1024;
const dirs = new Set(["LICENSES", "assets", "compiled"]);

function readFile(file, maximum) {
    const before = fs.lstatSync(file);
    if (!before.isFile() || before.nlink !== 1 || before.size > maximum) throw invalid("Expected a bounded regular file without links.");
    const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0));
    try {
        const opened = fs.fstatSync(fd);
        if (!opened.isFile() || opened.nlink !== 1 || opened.ino !== before.ino || opened.dev !== before.dev || opened.size !== before.size) throw invalid("File changed while opening.");
        const result = Buffer.alloc(opened.size + 1);
        let offset = 0;
        while (offset < result.length) {
            const n = fs.readSync(fd, result, offset, result.length - offset, offset);
            if (!n) break;
            offset += n;
        }
        const after = fs.fstatSync(fd);
        if (offset !== opened.size || after.mtimeMs !== opened.mtimeMs || after.ctimeMs !== opened.ctimeMs) throw invalid("File changed while reading.");
        return result.subarray(0, offset);
    } finally { fs.closeSync(fd); }
}

function scan(root) {
    const listing = new Map();
    const folded = new Set();
    let total = 0;
    function visit(relative) {
        const directory = path.join(root, relative);
        if (!fs.lstatSync(directory).isDirectory() || fs.realpathSync(directory) !== directory) throw invalid("Package paths must be regular directories without symlinks.");
        const dir = fs.opendirSync(directory);
        try {
            for (let entry; (entry = dir.readSync());) {
                const name = relative ? `${relative}/${entry.name}` : entry.name;
                const fold = name.toLowerCase();
                if (folded.has(fold) || folded.size >= limits.files + dirs.size) throw invalid("Too many entries or case-insensitive path collision.");
                folded.add(fold);
                if (entry.isDirectory() && !relative && dirs.has(name)) { visit(name); continue; }
                if (!entry.isFile() || !allowedFile(name) || listing.size === limits.files) throw invalid("Unsupported package file or directory.");
                const bytes = readFile(path.join(root, name), Math.min(limitFor(name), limits.bundle - total));
                total += bytes.length;
                listing.set(name, bytes);
            }
        } finally { dir.closeSync(); }
    }
    visit("");
    return listing;
}

function utf8(bytes) { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
function json(bytes, label) {
    if (!bytes) throw invalid(`Missing ${label}.`);
    let data, text;
    try { text = utf8(bytes); data = JSON.parse(text); }
    catch { throw invalid(`Invalid UTF-8 JSON in ${label}.`); }
    // JSON.parse otherwise silently takes the last duplicate key. Scan only
    // after validating JSON grammar; escaped spellings have the same key.
    const parts = text.match(/"(?:\\.|[^"\\])*"|[{}[\]:]/gs) || [];
    const containers = [];
    for (let i = 0; i < parts.length; i++) {
        const part = parts[i];
        if (part === "{") containers.push(new Set());
        else if (part === "[") containers.push(null);
        else if (part === "}" || part === "]") containers.pop();
        else if (part.startsWith('"') && parts[i + 1] === ":") {
            const key = JSON.parse(part);
            const present = containers.at(-1);
            if (present.has(key)) throw invalid(`Duplicate JSON key in ${label}.`);
            present.add(key);
        }
    }
    return data;
}

function bindAssets(tokens, assets) {
    for (const mode of modes) {
        for (const [role, expected] of [["heading.font", "font/woff2"], ["desktop.icon", "image/png"], ["desktop.wallpaper", "image/png"]]) {
            const id = tokens[mode][role];
            if (id === undefined) continue;
            const entry = assets.get(id);
            if (!entry || entry.mediaType !== expected) throw invalid(`Unknown or wrong asset type for ${mode}.${role}.`);
            if (role === "desktop.icon" && (entry.dimensions.width > 256 || entry.dimensions.height > 256)) throw invalid("Desktop icons are limited to 256 pixels per side.");
        }
    }
}

function loadPackage(directory, { sanitizeFonts = true } = {}) {
    return validateFiles(scan(path.resolve(directory)), { sanitizeFonts });
}

function validateFiles(files, { sanitizeFonts = true } = {}) {
    const manifest = checkManifest(json(files.get("manifest.json"), "manifest.json"));
    const tokens = checkTokens(json(files.get("tokens.json"), "tokens.json"));
    const assets = new Map();
    const unlisted = new Set([...files.keys()].filter(name => name.startsWith("assets/")));
    const notices = [...files].filter(([name]) => name.startsWith("LICENSES/"));
    if (manifest.assets.length && !notices.length) throw invalid("Packages with assets require at least one LICENSES/*.txt notice.");
    for (const [name, bytes] of notices) {
        try {
            const notice = utf8(bytes);
            if (!notice.trim() || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/.test(notice)) throw invalid("Not plain text.");
        }
        catch { throw invalid(`Invalid license notice: ${name}`); }
    }
    for (const entry of manifest.assets) {
        if (assets.has(entry.id) || !unlisted.delete(entry.path)) throw invalid("Duplicate asset ID, duplicate path, or missing asset.");
        const bytes = files.get(entry.path);
        const dimensions = checkAsset(entry, bytes, sanitizeFonts);
        assets.set(entry.id, { ...entry, bytes, dimensions });
    }
    if (unlisted.size) throw invalid("Asset files must all be declared in the manifest.");
    bindAssets(tokens, assets);
    return { files, manifest, tokens, assets, sourceDigest: fileDigest(files, true) };
}

function fileDigest(files, omitCss = false) {
    return sha256(JSON.stringify([...files].filter(([name]) => !(omitCss && name === "compiled/theme.css"))
        .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([name, bytes]) => [name, bytes.length, sha256(bytes)])));
}

module.exports = { loadPackage, validateFiles, allowedFile, limitFor, bindAssets, fileDigest, readFile, json, limits };
