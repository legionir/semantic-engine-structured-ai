"use strict";

// Unmounted APP-308 data-only compatibility boundary. Durably recording
// these bytes, tying them to a held root, and permitting activation require
// a separately trusted runtime. No package code runs in this module.
const { createHash } = require("node:crypto");
const { isAppOwnedReadLabel } = require("./AppOwnedReadPolicy");
const { ContractError } = require("./Contracts");

const MAX_FIELDS = 16;
const MAX_FILE_BYTES = 64 * 1024;
const MAX_TOTAL_BYTES = 512 * 1024;
const MAX_SCHEMA_BYTES = 4096;
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const hex = x => typeof x === "string" && /^[a-f0-9]{64}(?![\s\S])/.test(x);
const id = x => typeof x === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,95}(?![\s\S])/.test(x);
const version = x => typeof x === "string" && /^(?:0|[1-9][0-9]{0,8})(?:\.(?:0|[1-9][0-9]{0,8})){2}(?![\s\S])/.test(x);
const versionOrder = (left, right) => {
    const a = left.split(".").map(Number), b = right.split(".").map(Number);
    return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
};
const packageId = x => typeof x === "string" && x.length <= 100 && /^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*(?![\s\S])/.test(x);
const portable = label => isAppOwnedReadLabel(label) && !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/.test(label);
const exact = (item, names) => item && Object.getPrototypeOf(item) === Object.prototype && Reflect.ownKeys(item).length === names.length &&
    names.every(name => Object.hasOwn(Object.getOwnPropertyDescriptor(item, name) || {}, "value"));
const fields = ["catalogId", "projectId", "installationId", "packageId"];
const revisions = ["version", "lifecycleId", "manifestDigest", "schemaDigest"];
const compare = (a, b, keys) => keys.every(key => a[key] === b[key]);
const layoutSize = x => Number.isInteger(x) && x > 0 && x <= MAX_FILE_BYTES;
const unsafe = () => new ContractError("OS_APP_DATA_LAYOUT", "The exact private App data layout could not be verified.");

// Fixed on-disk wire proposal. This format describes leaf labels, sizes and
// optionality only, never bytes, paths, migration code, grants or secrets.
function encodeAppDataLayout(layout) {
    if (!exact(layout, ["schemaVersion", "dataVersion", "entries"]) || layout.schemaVersion !== 1 || !Number.isSafeInteger(layout.dataVersion) ||
        layout.dataVersion < 1 || layout.dataVersion > 65535 || !Array.isArray(layout.entries) || layout.entries.length > MAX_FIELDS) throw unsafe();
    const unique = new Set();
    let budget = 0;
    const entries = Array.from(layout.entries, entry => {
        if (!exact(entry, ["label", "required", "maxBytes"]) || !portable(entry.label) || unique.has(entry.label) ||
            typeof entry.required !== "boolean" || !layoutSize(entry.maxBytes)) throw unsafe();
        unique.add(entry.label);
        budget += entry.maxBytes;
        return { label: entry.label, required: entry.required, maxBytes: entry.maxBytes };
    }).sort((left, right) => left.label < right.label ? -1 : left.label > right.label ? 1 : 0);
    if (budget > MAX_TOTAL_BYTES) throw unsafe();
    return Buffer.from(`${JSON.stringify({ schemaVersion: 1, dataVersion: layout.dataVersion, entries })}\n`);
}

function parseLayout(bytes, expected) {
    if (!Buffer.isBuffer(bytes) || bytes.length < 1 || bytes.length > MAX_SCHEMA_BYTES || !hex(expected) || hash(bytes) !== expected) throw unsafe();
    try {
        const data = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
        if (!encodeAppDataLayout(data).equals(bytes)) throw unsafe();
        return data;
    } catch { throw unsafe(); }
}

function validRoot(root) {
    const extra = ["rootId", "rootGeneration", "lifecycleId", "state", "inventorySha256"];
    return exact(root, [...fields, ...extra]) && id(root.rootId) && id(root.rootGeneration) && id(root.lifecycleId) &&
        root.state === "stopped-and-held" && hex(root.inventorySha256);
}

function validRevision(value) {
    return exact(value, [...fields, ...revisions]) && fields.slice(0, 3).every(key => id(value[key])) && packageId(value.packageId) &&
        version(value.version) && id(value.lifecycleId) && hex(value.manifestDigest) && hex(value.schemaDigest);
}

function validateInventory(entries, inventory) {
    if (!Array.isArray(inventory) || inventory.length > MAX_FIELDS) throw unsafe();
    const schema = new Map(entries.map(entry => [entry.label, entry]));
    const seen = new Set();
    const row = Array.from(inventory, entry => {
        if (!exact(entry, ["label", "bytes", "sha256"]) || !portable(entry.label) || seen.has(entry.label) || !hex(entry.sha256) ||
            !schema.has(entry.label) || !Number.isInteger(entry.bytes) || entry.bytes < 0 || entry.bytes > schema.get(entry.label).maxBytes) throw unsafe();
        seen.add(entry.label);
        return [entry.label, entry.bytes, entry.sha256];
    }).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
    if (entries.some(entry => entry.required && !seen.has(entry.label))) throw unsafe();
    return hash(JSON.stringify(row));
}

// The caller must attest the held stopped root, exact installed manifest and
// inventory independently. A manifest, read response or JSON request does
// not establish those facts. This returns a recommendation, never permission.
function reviewAppDataTransition(input) {
    if (!exact(input, ["direction", "current", "target", "retained", "root", "layout", "targetLayout", "inventory"])) throw unsafe();
    const { direction, current, target, retained, root, layout, targetLayout, inventory } = input;
    if (!(direction === "update" || direction === "rollback") || !validRevision(current) || !validRevision(target) || !validRoot(root) ||
        !compare(current, target, fields) || !compare(current, root, [...fields, "lifecycleId"]) ||
        current.lifecycleId === target.lifecycleId || current.manifestDigest === target.manifestDigest ||
        (direction === "update" ? versionOrder(target.version, current.version) <= 0 : versionOrder(target.version, current.version) >= 0)) throw unsafe();
    if (direction === "rollback") {
        if (!validRevision(retained) || !compare(target, retained, [...fields, ...revisions])) throw unsafe();
    } else if (retained !== null) throw unsafe();
    const active = parseLayout(layout, current.schemaDigest);
    parseLayout(targetLayout, target.schemaDigest);
    if (validateInventory(active.entries, inventory) !== root.inventorySha256) throw unsafe();
    // No permissive partial-compatibility inference or migration fallback.
    // Even keeping bytes requires fresh lifecycle and authority before use.
    const sameSchema = current.schemaDigest === target.schemaDigest;
    const selection = hash(JSON.stringify([direction, fields.map(key => current[key]), revisions.map(key => current[key]),
        revisions.map(key => target[key]), root.rootId, root.rootGeneration, root.inventorySha256]));
    return { schemaVersion: 1, outcome: sameSchema ? "retain-reviewed-layout" : "requires-explicit-migration", reviewSha256: selection,
        from: current.version, to: target.version, newLaunchAndReviewRequired: true };
}

module.exports = { encodeAppDataLayout, reviewAppDataTransition };
