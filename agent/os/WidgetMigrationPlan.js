"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { isDeepStrictEqual } = require("node:util");
const { ContractError } = require("./Contracts");
const { version: versionSchema } = require("./DomainSchemas");
const { ID_PATTERN } = require("../dashboard/WidgetStore");
const { manifestForWidget } = require("./WidgetImport");
const { MAX_BYTES: CATALOG_LIMIT, manifestKey, migrate } = require("./PlatformStore");
const { requireReady } = require("./StoreGuard");

const MAX_ENTRIES = 256;
const WIDGET_LIMIT = 32 * 1024;
const versionPattern = new RegExp(versionSchema.pattern);
const unsafe = () => new ContractError("OS_WIDGET_PLAN_UNAVAILABLE", "Use readable, stable widget and destination directories. No files were changed.");
const capped = () => new ContractError("OS_WIDGET_PLAN_LIMIT", `The widget directory has more than ${MAX_ENTRIES} entries. Choose a smaller offline copy.`);
const equalStat = (a, b) => a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;
const stamp = name => fs.lstatSync(name, { bigint: true });
const decode = bytes => JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));

function checkedFile(file, limit, { privateSource = false } = {}) {
    const before = stamp(file);
    if (!before.isFile() || (privateSource && (before.nlink !== 1n || before.uid !== BigInt(process.getuid()) || (before.mode & 0o022n) !== 0n))) throw unsafe();
    if (before.size > BigInt(limit)) throw new ContractError("OS_WIDGET_FILE_LIMIT", "Definition exceeds its preview size limit.");
    const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0));
    try {
        const opened = fs.fstatSync(fd, { bigint: true });
        if (!opened.isFile() || !equalStat(before, opened)) throw unsafe();
        const bytes = Buffer.alloc(Number(opened.size) + 1);
        let offset = 0;
        while (offset < bytes.length) {
            const read = fs.readSync(fd, bytes, offset, bytes.length - offset, null);
            if (!read) break;
            offset += read;
        }
        if (offset !== Number(opened.size) || !equalStat(opened, fs.fstatSync(fd, { bigint: true })) || !equalStat(opened, stamp(file))) throw unsafe();
        return bytes.subarray(0, offset);
    } finally { fs.closeSync(fd); }
}

function catalogAt(root) {
    requireReady(root);
    const file = path.join(root, "catalog.json");
    if (!fs.lstatSync(file, { throwIfNoEntry: false })) return new Map();
    const { packages } = migrate(decode(checkedFile(file, CATALOG_LIMIT)));
    return new Map(packages.map(row => [manifestKey(row.active), row]));
}

function namesIn(root) {
    const source = fs.opendirSync(root);
    const names = [];
    let count = 0;
    try {
        for (let item; (item = source.readSync());) {
            if (++count > MAX_ENTRIES) throw capped();
            const id = item.name.endsWith(".json") ? item.name.slice(0, -5) : "";
            if (ID_PATTERN.test(id) && !/[\r\n]/u.test(id)) names.push(id);
        }
    } finally { source.closeSync(); }
    return { names: names.sort(), ignoredEntries: count - names.length };
}

function assess(root, id, destination, version) {
    let input;
    try { input = decode(checkedFile(path.join(root, `${id}.json`), WIDGET_LIMIT)); }
    catch (error) {
        const result = error.code === "OS_WIDGET_FILE_LIMIT" ? "too-large" :
            (error instanceof SyntaxError || error.code === "ERR_ENCODING_INVALID_ENCODED_DATA") ? "invalid-definition" : "unreadable";
        return { widgetId: id, result };
    }
    if (!input || typeof input !== "object" || Array.isArray(input)) return { widgetId: id, result: "invalid-definition" };
    let manifest;
    try { manifest = manifestForWidget(input, id, version); }
    catch (error) {
        if (error.code === "OS_WIDGET_IMPORT_UNSUPPORTED") return { widgetId: id, result: "keep-on-home" };
        if (error.invalid || error.code === "OS_INVALID_CONTRACT") return { widgetId: id, result: "invalid-definition" };
        throw error;
    }
    const existing = destination.get(manifestKey(manifest));
    return { widgetId: id, packageId: manifest.id, version: manifest.version,
        result: existing ? (isDeepStrictEqual(existing.active, manifest) ? "already-current" : "destination-occupied") : "copy-eligible",
        ...(existing ? { existingVersion: existing.active.version, existingEnabled: existing.enabled !== false } : {}),
        definitionSha256: createHash("sha256").update(JSON.stringify(manifest)).digest("hex") };
}

function planWidgetImport(root, catalog, version = "1.0.0") {
    if (typeof version !== "string" || !versionPattern.test(version) || /[\r\n]/u.test(version)) {
        throw new ContractError("OS_WIDGET_PLAN_VERSION", "Choose an exact numeric package version.");
    }
    try {
        const before = stamp(root), catalogBefore = stamp(catalog);
        if (!before.isDirectory() || !catalogBefore.isDirectory() || (before.dev === catalogBefore.dev && before.ino === catalogBefore.ino)) throw unsafe();
        const { names, ignoredEntries } = namesIn(root);
        const destination = catalogAt(catalog);
        const widgets = names.map(id => assess(root, id, destination, version));
        if (!equalStat(before, stamp(root)) || !equalStat(catalogBefore, stamp(catalog))) throw unsafe();
        return { schemaVersion: 1, kind: "widget-migration-plan", version, ignoredEntries, widgets };
    } catch (error) {
        if (error instanceof ContractError && error.code === "OS_WIDGET_PLAN_LIMIT") throw error;
        throw unsafe();
    }
}

module.exports = { planWidgetImport, checkedFile };
