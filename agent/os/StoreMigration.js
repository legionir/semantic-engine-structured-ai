"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { isUtf8 } = require("node:buffer");
const AtomicFile = require("../persistence/AtomicFile");
const RunLock = require("../persistence/RunLock");
const { ContractError } = require("./Contracts");
const { requireReady } = require("./StoreGuard");
const catalog = require("./PlatformStore");
const queue = require("./TaskStore");

const stores = [
    { file: "catalog.json", current: 1, previous: [0], maxBytes: catalog.MAX_BYTES,
        empty: () => ({ schemaVersion: 1, packages: [], events: [] }), convert: catalog.migrate },
    { file: "tasks.json", current: queue.SCHEMA_VERSION, previous: [1, 2], maxBytes: queue.MAX_BYTES,
        empty: queue.empty, convert: queue.verify }
];
const privateWrite = { mode: 0o600, fsync: true, syncDir: true };

function migrationError(code, file, message) {
    return new ContractError(code, `${file}: ${message}`);
}

function readBounded(file, { file: name, maxBytes }) {
    let stat;
    try { stat = fs.lstatSync(file); }
    catch (error) { if (error.code === "ENOENT") return null; throw error; }
    if (!stat.isFile() || stat.size > maxBytes) throw migrationError("OS_MIGRATION_INVALID", name, "Expected a bounded regular file.");
    const fd = fs.openSync(file, "r");
    try {
        const actual = fs.fstatSync(fd);
        if (actual.dev !== stat.dev || actual.ino !== stat.ino || actual.size !== stat.size) {
            throw migrationError("OS_MIGRATION_INVALID", name, "The file changed while it was being checked.");
        }
        const bytes = Buffer.alloc(stat.size + 1);
        let length = 0;
        while (length < bytes.length) {
            const count = fs.readSync(fd, bytes, length, bytes.length - length, length);
            if (count === 0) break;
            length += count;
        }
        if (length !== stat.size) throw migrationError("OS_MIGRATION_INVALID", name, "The file changed while it was being checked.");
        return bytes.subarray(0, length);
    } finally { fs.closeSync(fd); }
}

function parse(bytes, name) {
    if (!isUtf8(bytes)) throw migrationError("OS_MIGRATION_INVALID", name, "Expected UTF-8 JSON.");
    try { return JSON.parse(bytes.toString("utf8")); }
    catch (error) {
        if (error instanceof SyntaxError) throw migrationError("OS_MIGRATION_INVALID", name, "Expected valid JSON.");
        throw error;
    }
}

function prepare(root, spec) {
    const { file, current, previous } = spec;
    const target = path.join(root, file);
    const original = readBounded(target, spec);
    const input = original === null ? null : parse(original, file);
    const from = input?.schemaVersion ?? null;
    if (original !== null && !previous.includes(from) && from !== current) {
        throw migrationError("OS_MIGRATION_VERSION", file, "Unsupported version. Nothing was changed.");
    }
    const data = original === null ? spec.empty() : spec.convert(input);
    const action = original === null ? "initialize" : from === current ? "unchanged" : "upgrade";
    const snapshot = action === "upgrade" ? `${file}.before-v${current}` : null;
    const archived = snapshot && readBounded(path.join(root, snapshot), spec);
    if (archived && !archived.equals(original)) {
        throw migrationError("OS_MIGRATION_SNAPSHOT_CONFLICT", file, "The pre-upgrade snapshot differs from the source. Neither was replaced.");
    }
    const output = action === "unchanged" ? null : Buffer.from(`${JSON.stringify(data)}\n`);
    if (output && output.length > spec.maxBytes) throw migrationError("OS_MIGRATION_FULL", file, "The upgraded snapshot would exceed the store limit.");
    return { report: { file, from, to: current, action, snapshot }, target, original, archived, output,
        running: Array.isArray(data.tasks) && data.tasks.some(row => row.status === "running") };
}

function runMigration(root, { apply = false } = {}) {
    requireReady(root);
    if (apply) fs.mkdirSync(root, { recursive: true, mode: 0o700 });
    const release = apply ? RunLock.acquire(root, { owner: "agent-os-migration" }) : null;
    try {
        requireReady(root);
        const entries = stores.map(spec => prepare(root, spec));
        const changes = entries.some(row => row.output);
        const blockedBy = changes && entries.some(row => row.running) ? "OS_MIGRATION_ACTIVE" : null;
        if (apply && changes) {
            if (blockedBy) throw new ContractError(blockedBy, "Stop the preview Worker and resolve running tasks before applying a migration.");
            // The catalog and queue have independent versioned readers. Either
            // complete individual commit can be resumed without rewriting it.
            for (const row of entries) {
                if (!row.output) continue;
                if (row.report.snapshot && !row.archived) AtomicFile.writeFile(path.join(root, row.report.snapshot), row.original, privateWrite);
                AtomicFile.writeFile(row.target, row.output, privateWrite);
            }
        }
        return { schemaVersion: 1, applied: apply, blockedBy, stores: entries.map(row => row.report) };
    } finally { release?.(); }
}

module.exports = { runMigration };
