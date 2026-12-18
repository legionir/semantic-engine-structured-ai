"use strict";

const fs = require("fs");
const path = require("path");
const AtomicFile = require("../persistence/AtomicFile");
const RunLock = require("../persistence/RunLock");
const { digest, isConsumer, isProducer, validGrant } = require("./CapabilityManifests");
const { requireReady, requireReadyAsync } = require("./StoreGuard");
const { ContractError, validate } = require("./Contracts");

const MAX_BYTES = 4 * 1024 * 1024;
const FILE = "catalog.json";
const installation = new WeakMap();

// Only register rows read from the installed store, after complete validation.
// Shape validation and backup verification alone do not confer membership.
function identifySnapshot(state) {
    const snapshot = Object.freeze({});
    for (const row of state.packages) {
        if (!isConsumer(row.active) && !isProducer(row.active)) continue;
        const grant = row.serviceGrant;
        installation.set(row, { active: row.active, enabled: row.enabled, grant, grantDigest: grant == null ? null : digest(grant),
            identity: Object.freeze({ snapshot, digest: digest(row.active) }) });
    }
    return state;
}

function installedIdentity(row) {
    const saved = installation.get(row);
    if (!saved || row.active !== saved.active || row.enabled !== saved.enabled || row.serviceGrant !== saved.grant) return null;
    try {
        const grant = row.serviceGrant;
        return digest(row.active) === saved.identity.digest && (grant == null ? null : digest(grant)) === saved.grantDigest ? saved.identity : null;
    } catch { return null; }
}

function corrupt() {
    return new ContractError("OS_CORRUPT_CATALOG", "The OS catalog is invalid; it was not modified.");
}

function manifestKey({ id, scope }) {
    return JSON.stringify([scope.kind, scope.id ?? null, id]);
}

function checked(state) {
    if (!state || !Array.isArray(state.packages) || !Array.isArray(state.events)) throw corrupt();
    const keys = new Set();
    for (const row of state.packages) {
        if (!row || !Object.hasOwn(row, "active") || !Object.hasOwn(row, "previous") || (row.enabled !== undefined && typeof row.enabled !== "boolean")) throw corrupt();
        validate("manifest", row.active);
        if (!validGrant(row.active, row.serviceGrant)) throw corrupt();
        const key = manifestKey(row.active);
        if (keys.has(key)) throw corrupt();
        keys.add(key);
        if (row.previous !== null) {
            validate("manifest", row.previous);
            if (manifestKey(row.previous) !== key || row.previous.type !== row.active.type || row.previous.version === row.active.version) throw corrupt();
        }
    }
    for (const event of state.events) validate("event", event);
    return state;
}

function migrate(state) {
    if (state?.schemaVersion === 0 && Array.isArray(state.manifests)) {
        // Version 0 was the import format; no data in other repositories is touched.
        return checked({ schemaVersion: 1, packages: state.manifests.map(active => ({ active, previous: null })), events: [] });
    }
    if (state?.schemaVersion !== 1) throw new ContractError("OS_UNSUPPORTED_CATALOG", "Unsupported OS catalog version; it was not modified.");
    return checked(state);
}

function readBytes(root) {
    let fd;
    try {
        fd = fs.openSync(path.join(root, FILE), "r");
    } catch (error) {
        if (error.code === "ENOENT") return null;
        throw error;
    }
    let bytes;
    try {
        const details = fs.fstatSync(fd);
        if (!details.isFile() || details.size > MAX_BYTES) throw corrupt();
        // One extra byte detects an externally lengthened file without an unbounded read.
        const buffer = Buffer.alloc(details.size + 1);
        const length = fs.readSync(fd, buffer, 0, buffer.length, 0);
        if (length !== details.size) throw corrupt();
        bytes = buffer.subarray(0, length);
    } finally {
        fs.closeSync(fd);
    }
    return bytes;
}

function read(root) {
    requireReady(root);
    return identifySnapshot(parse(readBytes(root)));
}

function parse(bytes) {
    if (bytes === null) return { schemaVersion: 1, packages: [], events: [] };
    let state;
    try {
        state = JSON.parse(bytes.toString("utf8"));
    } catch (error) {
        if (error instanceof SyntaxError) throw corrupt();
        throw error;
    }
    return migrate(state);
}

async function readForDisplay(root) {
    await requireReadyAsync(root);
    let file;
    try {
        file = await fs.promises.open(path.join(root, FILE), "r");
    } catch (error) {
        if (error.code === "ENOENT") return { schemaVersion: 1, packages: [], events: [] };
        throw error;
    }
    try {
        const details = await file.stat();
        if (!details.isFile() || details.size > MAX_BYTES) throw corrupt();
        const data = Buffer.alloc(details.size + 1);
        let length = 0;
        while (length < data.length) {
            const { bytesRead } = await file.read(data, length, data.length - length, length);
            if (!bytesRead) break;
            length += bytesRead;
        }
        if (length !== details.size) throw corrupt();
        return identifySnapshot(parse(data.subarray(0, length)));
    } finally {
        await file.close();
    }
}

function transaction(root, change) {
    requireReady(root);
    fs.mkdirSync(root, { mode: 0o700, recursive: true });
    const release = RunLock.acquire(root, { owner: "agent-os-catalog" });
    try {
        requireReady(root);
        const current = readBytes(root);
        const state = identifySnapshot(parse(current));
        const result = change(state);
        const encoded = Buffer.from(JSON.stringify(checked(state)) + "\n", "utf8");
        if (encoded.length > MAX_BYTES) throw new ContractError("OS_CATALOG_FULL", "The OS catalog is full; it was not modified.");
        // A replay of the already published transaction must not replace the
        // same snapshot again. A legacy v0 snapshot still converts to v1.
        if (!current?.equals(encoded)) AtomicFile.writeFile(path.join(root, FILE), encoded, { mode: 0o600, fsync: true, syncDir: true });
        return result;
    } finally {
        release();
    }
}

module.exports = { MAX_BYTES, installedIdentity, manifestKey, migrate, read, readForDisplay, transaction };
