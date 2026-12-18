"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const { ContractError, packageEvent } = require("./Contracts");
const { manifestKey, read, transaction } = require("./PlatformStore");
const { version: versionSchema } = require("./DomainSchemas");
const { ID_PATTERN } = require("../dashboard/WidgetStore");
const { manifestForWidget } = require("./WidgetImport");
const { isLifecycleEvent } = require("./EventCatalog");
const { checkedFile } = require("./WidgetMigrationPlan");

const MAX_SELECTED = 16;
const MAX_BYTES = 32 * 1024;
const versionPattern = new RegExp(versionSchema.pattern);
const allowedFields = new Set(["id", "title", "section", "order", "text", "display", "fields", "link"]);
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const bad = (code, message) => new ContractError(`OS_WIDGET_COPY_${code}`, message);
const unavailable = () => bad("UNAVAILABLE", "Use separate private Linux directories and readable offline widget files. No catalog data was changed.");
const unsupported = () => bad("UNSUPPORTED", "Select only source-free text block widgets with no link or extra fields. No catalog data was changed.");
const changed = () => bad("STALE", "The preview is missing or no longer matches. Review it again. No catalog data was changed.");
const occupied = () => bad("OCCUPIED", "A selected system widget ID already exists. No catalog data was changed.");

function selectIds(ids, version) {
    if (typeof version !== "string" || version.length > 29 || !versionPattern.test(version) || /[\r\n]/.test(version) ||
        !Array.isArray(ids) || ids.length === 0 || ids.length > MAX_SELECTED || new Set(ids).size !== ids.length ||
        ids.some(id => typeof id !== "string" || id.length > 40 || !ID_PATTERN.test(id) || /[\r\n]/.test(id))) throw bad("SELECTION", "Choose 1 to 16 distinct widget IDs and an exact version.");
    return [...ids].sort();
}

function directory(root) {
    if (process.platform !== "linux" || typeof root !== "string" || !path.isAbsolute(root) || path.resolve(root) !== root) throw unavailable();
    let stat, actual;
    try {
        stat = fs.lstatSync(root, { bigint: true });
        actual = fs.realpathSync(root);
    }
    catch (error) { if (error.syscall) throw unavailable(); throw error; }
    if (actual !== root || !stat.isDirectory() || stat.uid !== BigInt(process.getuid()) || (stat.mode & 0o077n) !== 0n || stat.birthtimeNs <= 0n) throw unavailable();
    return [root, String(stat.dev), String(stat.ino), String(stat.birthtimeNs)];
}

function readSelection(root, ids, version) {
    return ids.map(id => {
        let bytes, input;
        try {
            bytes = checkedFile(path.join(root, `${id}.json`), MAX_BYTES, { privateSource: true });
            input = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
        } catch (error) {
            if (error instanceof ContractError || error instanceof SyntaxError || error.code === "ERR_ENCODING_INVALID_ENCODED_DATA" || error.syscall) throw unavailable();
            throw error;
        }
        if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).some(key => !allowedFields.has(key)) ||
            (Object.hasOwn(input, "order") && !Number.isSafeInteger(input.order))) throw unsupported();
        let manifest;
        try { manifest = manifestForWidget(input, id, version); }
        catch (error) { if (error instanceof ContractError || error.invalid) throw unsupported(); throw error; }
        return { widgetId: id, manifest, sourceSha256: hash(bytes), definitionSha256: hash(JSON.stringify(manifest)) };
    });
}

function destinationFile(root) {
    let file;
    try { file = fs.lstatSync(path.join(root, "catalog.json"), { throwIfNoEntry: false }); }
    catch (error) { if (error.syscall) throw unavailable(); throw error; }
    if (file && (!file.isFile() || file.nlink !== 1 || file.uid !== process.getuid() || (file.mode & 0o077) !== 0)) throw unavailable();
}

function binding(source, target) {
    const from = directory(source), to = directory(target);
    if ((from[1] === to[1] && from[2] === to[2]) || target.startsWith(source + path.sep) || source.startsWith(target + path.sep)) throw unavailable();
    return JSON.stringify([from, to]);
}

function reviewFor(scope, version, rows, state) {
    const latest = new Map();
    const keys = new Set(rows.map(({ manifest }) => manifestKey(manifest)));
    for (const event of state.events) {
        if (!isLifecycleEvent(event)) continue;
        const key = manifestKey({ id: event.payload.packageId, scope: event.scope });
        if (keys.has(key)) latest.set(key, event.id);
    }
    return hash(JSON.stringify(["agent-os-reviewed-widget-copy-v1", scope, version,
        rows.map(({ widgetId, manifest, sourceSha256, definitionSha256 }) =>
            [widgetId, sourceSha256, definitionSha256, latest.get(manifestKey(manifest)) ?? null])]));
}

function checkUnoccupied(state, rows) {
    const installed = new Set(state.packages.map(row => manifestKey(row.active)));
    if (rows.some(({ manifest }) => installed.has(manifestKey(manifest)))) throw occupied();
}

function summaryRows(rows) {
    return rows.map(({ widgetId, manifest, sourceSha256, definitionSha256 }) => ({ widgetId, packageId: manifest.id,
        version: manifest.version, sourceSha256, definitionSha256 }));
}

function reviewWidgetCopy(source, target, version, requestedIds) {
    const ids = selectIds(requestedIds, version);
    const scope = binding(source, target);
    const rows = readSelection(source, ids, version);
    destinationFile(target);
    const state = read(target);
    checkUnoccupied(state, rows);
    if (binding(source, target) !== scope) throw changed();
    return { kind: "widget-copy-review", source, destination: target, activation: "disabled", widgets: summaryRows(rows),
        reviewSha256: reviewFor(scope, version, rows, state), note: "Review the selected offline files. Text may contain private material; titles and sections are visible as catalog metadata even while disabled." };
}

function applyWidgetCopy(source, target, version, requestedIds, expect) {
    if (typeof expect !== "string" || expect.length !== 64 || !/^[a-f0-9]{64}$/.test(expect)) throw changed();
    const ids = selectIds(requestedIds, version);
    const scope = binding(source, target);
    destinationFile(target);
    // Only the explicitly selected files are read. A catalog writer cannot
    // claim an ID between the occupancy check and the single snapshot write.
    return transaction(target, state => {
        destinationFile(target);
        const rows = readSelection(source, ids, version);
        checkUnoccupied(state, rows);
        if (binding(source, target) !== scope || reviewFor(scope, version, rows, state) !== expect) throw changed();
        const meta = { actor: "local-operator", correlationId: randomUUID() };
        for (const { manifest } of rows) {
            state.packages.push({ active: manifest, previous: null, enabled: false });
            state.events.push(packageEvent("registered", manifest, meta));
        }
        return { kind: "widget-copy-applied", destination: target, activation: "disabled", widgets: summaryRows(rows) };
    });
}

module.exports = { reviewWidgetCopy, applyWidgetCopy };
