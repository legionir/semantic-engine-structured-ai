"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { isDeepStrictEqual } = require("node:util");
const AtomicFile = require("../persistence/AtomicFile");
const RunLock = require("../persistence/RunLock");
const { resolveDataHome } = require("../projects/ProjectStore");
const { ContractError } = require("./Contracts");

const MAX_BYTES = 16 * 1024;
const builtIn = new Set(["welcome", "console", "widgets", "notifications", "system", "terminal", "files", "package-files"]);
const projectTarget = /^(?:project:|resource:project-activity:)([A-Za-z0-9][A-Za-z0-9._-]{0,127})$/;
const projectIdForTarget = id => typeof id === "string" ? projectTarget.exec(id)?.[1] ?? null : null;
const target = id => typeof id === "string" && (
    (id.startsWith("built-in:") && builtIn.has(id.slice(9))) ||
    projectIdForTarget(id) !== null ||
    /^card:[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/.test(id) && id.length <= 105
);
const spaceId = /^space-([1-9][0-9]{0,3})$/;
const keys = (value, names) => Boolean(value && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).length === names.length && names.every(key => Object.hasOwn(value, key)));
const validRevision = n => Number.isSafeInteger(n) && n >= 0 && n < Number.MAX_SAFE_INTEGER - 1;
const invalid = () => new ContractError("OS_OWNER_DESKTOP_INVALID", "The Desktop layout has unsupported values or exceeds its limits.");
const corrupt = () => new ContractError("OS_OWNER_DESKTOP_CORRUPT", "The saved Desktop layout is unavailable; it was not changed.");
const blank = () => ({ schemaVersion: 1, revision: 0, updatedAt: null, layout: null, restoreOnSignIn: false });
const coord = n => Number.isInteger(n) && n >= 0 && n <= 10000;

function layoutOf(raw) {
    if (!keys(raw, ["spaces", "selected", "windows", "pins"]) || !Array.isArray(raw.spaces) || raw.spaces.length > 6) throw invalid();
    const spaces = new Set(raw.spaces);
    if (spaces.size !== raw.spaces.length || !spaces.has("space-1") || !spaces.has(raw.selected) ||
        raw.spaces.some(id => typeof id !== "string" || !spaceId.test(id))) throw invalid();
    if (!Array.isArray(raw.pins) || raw.pins.length > 32 || new Set(raw.pins).size !== raw.pins.length || raw.pins.some(id => !target(id))) throw invalid();
    if (!Array.isArray(raw.windows) || raw.windows.length > 24) throw invalid();
    const seen = new Set();
    const windows = raw.windows.map(row => {
        if (!keys(row, ["id", "space", "bounds", "maximized", "minimized"]) || !target(row.id) || seen.has(row.id) || !spaces.has(row.space) ||
            typeof row.maximized !== "boolean" || typeof row.minimized !== "boolean" || !keys(row.bounds, ["x", "y", "w", "h"]) ||
            !Object.values(row.bounds).every(coord) || row.bounds.w === 0 || row.bounds.h === 0) throw invalid();
        seen.add(row.id);
        const { x, y, w, h } = row.bounds;
        return { id: row.id, space: row.space, bounds: { x, y, w, h }, maximized: row.maximized, minimized: row.minimized };
    });
    return { spaces: [...spaces], selected: raw.selected, windows, pins: [...raw.pins] };
}

function privateDirectory(directory, create = false) {
    if (create) fs.mkdirSync(directory, { mode: 0o700, recursive: true });
    try {
        const info = fs.lstatSync(directory);
        if (!info.isDirectory() || (process.platform !== "win32" && (info.mode & 0o077))) throw corrupt();
        return true;
    } catch (error) {
        if (!create && error.code === "ENOENT") return false;
        throw error;
    }
}

function atDataHome(dataHome) { return path.join(dataHome, "agent-os-owner"); }
function root() { return atDataHome(resolveDataHome()); }

function checked(data) {
    if (!keys(data, ["schemaVersion", "revision", "updatedAt", "layout", "restoreOnSignIn"]) || data.schemaVersion !== 1 || !validRevision(data.revision) || data.revision === 0 ||
        !Number.isSafeInteger(data.updatedAt) || data.updatedAt < 0 || typeof data.restoreOnSignIn !== "boolean") throw corrupt();
    return { ...data, layout: layoutOf(data.layout) };
}

function read(directory = root()) {
    if (!privateDirectory(directory)) return blank();
    let file;
    const filePath = path.join(directory, "desktop.json");
    try {
        if (!fs.lstatSync(filePath).isFile()) throw corrupt();
        file = fs.openSync(filePath, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    } catch (error) { if (error.code === "ENOENT") return blank(); throw error; }
    try {
        const info = fs.fstatSync(file);
        if (!info.isFile() || info.size > MAX_BYTES || (process.platform !== "win32" && (info.mode & 0o077))) throw corrupt();
        const bytes = Buffer.alloc(info.size + 1);
        let length = 0;
        while (length < bytes.length) {
            const actual = fs.readSync(file, bytes, length, bytes.length - length, length);
            if (!actual) break;
            length += actual;
        }
        if (info.size !== length) throw corrupt();
        const data = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, length)));
        return checked(data);
    } catch (error) {
        if (error instanceof SyntaxError || error.code === "ERR_ENCODING_INVALID_ENCODED_DATA" || error.code === "OS_OWNER_DESKTOP_INVALID") throw corrupt();
        throw error;
    } finally { fs.closeSync(file); }
}

function save(input, directory = root()) {
    if (!keys(input, ["revision", "layout", "restoreOnSignIn"]) || !validRevision(input.revision) || typeof input.restoreOnSignIn !== "boolean") throw invalid();
    const layout = layoutOf(input.layout);
    privateDirectory(directory, true);
    const release = RunLock.acquire(directory, { owner: "agent-os-owner-desktop" });
    try {
        const current = read(directory);
        if (current.revision !== input.revision) throw new ContractError("OS_OWNER_DESKTOP_CONFLICT", "The saved Desktop changed. Reload it or keep your current layout.");
        if (current.restoreOnSignIn === input.restoreOnSignIn && isDeepStrictEqual(current.layout, layout)) return current;
        if (!validRevision(current.revision + 1)) throw corrupt();
        const next = { schemaVersion: 1, revision: current.revision + 1, updatedAt: Date.now(), layout, restoreOnSignIn: input.restoreOnSignIn };
        const data = `${JSON.stringify(next)}\n`;
        if (Buffer.byteLength(data) > MAX_BYTES) throw invalid();
        AtomicFile.writeFile(path.join(directory, "desktop.json"), data, { mode: 0o600, fsync: true, syncDir: true });
        return next;
    } finally { release(); }
}

module.exports = { read, save, projectIdForTarget, atDataHome, checked, MAX_BYTES };
