"use strict";

const fs = require("fs");
const path = require("path");
const { ContractError } = require("./Contracts");
const RunLock = require("../persistence/RunLock");
const AtomicFile = require("../persistence/AtomicFile");
const catalog = require("./PlatformStore");
const queue = require("./TaskStore");
const notes = require("./Notes");
const { requireReady, restoreMarker } = require("./StoreGuard");
const { checkedBytes, invalid, privateMode, publishBackup, readEnvelope } = require("./BackupFiles");

const MAX_PAYLOAD_BYTES = catalog.MAX_BYTES + queue.MAX_BYTES + notes.MAX_FILE_BYTES + 1024;
const MAX_FILE_BYTES = MAX_PAYLOAD_BYTES + 512;

function noActiveTasks(snapshot) {
    if (snapshot.tasks.some(row => row.status === "running")) {
        throw new ContractError("OS_BACKUP_ACTIVE_TASKS", "Stop processing and wait for active manifest tasks before copying the store.");
    }
}

function exportBackup(root, target) {
    requireReady(root);
    const basename = path.basename(target).toLowerCase();
    if (!basename.endsWith(".agent-os-backup.json")) throw new ContractError("OS_BACKUP_NAME", "Backup names must end in .agent-os-backup.json.");
    if (!fs.statSync(root).isDirectory()) throw invalid();
    const release = RunLock.acquire(root, { owner: "agent-os-backup" });
    let payload;
    try {
        const tasks = queue.read(root);
        const packages = catalog.read(root);
        noActiveTasks(tasks);
        payload = { bundleVersion: 1, packages, tasks, notes: notes.read(root) };
    } finally {
        release();
    }
    return publishBackup(target, payload, MAX_PAYLOAD_BYTES, readBackup);
}

function readBackup(file, expectedFileSha256) {
    const { payload, checksum, fileSha256 } = readEnvelope(file, MAX_FILE_BYTES, expectedFileSha256);
    if (payload.bundleVersion !== 1 || !Object.hasOwn(payload, "packages") || !Object.hasOwn(payload, "tasks") ||
        Object.keys(payload).some(key => !["bundleVersion", "packages", "tasks", "notes"].includes(key))) throw invalid();
    const packages = catalog.migrate(payload.packages);
    const tasks = queue.verify(payload.tasks);
    const catalogLine = `${JSON.stringify(packages)}\n`;
    const taskLine = `${JSON.stringify(tasks)}\n`;
    if (Buffer.byteLength(catalogLine) > catalog.MAX_BYTES || Buffer.byteLength(taskLine) > queue.MAX_BYTES) throw invalid();
    noActiveTasks(tasks);
    const note = payload.notes === undefined ? null : notes.checked(payload.notes);
    const noteLine = note === null ? null : `${JSON.stringify(note)}\n`;
    const summary = { bundleVersion: 1, checksum, fileSha256, contents: {
        catalogVersion: payload.packages.schemaVersion, queueVersion: payload.tasks.schemaVersion, notesVersion: note?.schemaVersion ?? null
    } };
    return { catalogLine, taskLine, noteLine, summary };
}

function restoreBackup(parent, file, expectedFileSha256) {
    const snapshot = readBackup(file, expectedFileSha256);
    const root = fs.mkdtempSync(path.join(parent, "agent-os-restored-"));
    try {
        // Reserve a new directory; never write into a live or named old store.
        const marker = restoreMarker(root);
        AtomicFile.writeFile(marker, "1\n", privateMode);
        const files = [["catalog.json", snapshot.catalogLine], ["tasks.json", snapshot.taskLine], ["notes.json", snapshot.noteLine]]
            .filter(([, content]) => content !== null).map(([name, content]) => [path.join(root, name), Buffer.from(content)]);
        for (const [target, bytes] of files) AtomicFile.writeFile(target, bytes, privateMode);
        // Readers still refuse this directory throughout validation. Release
        // the marker only after every published file matches its checked input.
        for (const [target, bytes] of files) checkedBytes(target, bytes);
        fs.unlinkSync(marker);
        return { root, checksum: snapshot.summary.checksum };
    } catch (error) {
        fs.rmSync(root, { recursive: true, force: true });
        throw error;
    }
}

function verifyBackup(file) { return readBackup(file).summary; }

module.exports = { exportBackup, restoreBackup, verifyBackup };
