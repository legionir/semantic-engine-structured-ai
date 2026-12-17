"use strict";

const fs = require("fs");
const path = require("path");
const { createHash, randomUUID } = require("crypto");
const { ContractError } = require("./Contracts");
const RunLock = require("../persistence/RunLock");
const AtomicFile = require("../persistence/AtomicFile");
const catalog = require("./PlatformStore");
const queue = require("./TaskStore");
const notes = require("./Notes");
const { requireReady, restoreMarker } = require("./StoreGuard");

const MAX_PAYLOAD_BYTES = catalog.MAX_BYTES + queue.MAX_BYTES + notes.MAX_FILE_BYTES + 1024;
const MAX_FILE_BYTES = MAX_PAYLOAD_BYTES + 512;
const sha256 = text => createHash("sha256").update(text).digest("hex");

function invalid() { return new ContractError("OS_BACKUP_INVALID", "Invalid Agent OS backup; nothing was restored."); }

function noActiveTasks(snapshot) {
    if (snapshot.tasks.some(row => row.status === "running")) {
        throw new ContractError("OS_BACKUP_ACTIVE_TASKS", "Stop processing and wait for active manifest tasks before copying the store.");
    }
}

function writeNewFile(target, content) {
    const staged = path.join(path.dirname(target), `.agent-os-backup-${randomUUID()}.tmp`);
    AtomicFile.writeFile(staged, content, { mode: 0o600, fsync: true, syncDir: true });
    try {
        checkedBytes(staged, Buffer.from(content));
        readBackup(staged);
        // Exclusive publication keeps any existing backup intact.
        fs.linkSync(staged, target);
    } finally {
        fs.unlinkSync(staged);
    }
}

function boundedBytes(file, cap) {
    const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK || 0));
    try {
        const info = fs.fstatSync(fd);
        if (!info.isFile() || info.size > cap) throw invalid();
        const bytes = Buffer.alloc(info.size + 1);
        let length = 0;
        while (length < bytes.length) {
            const n = fs.readSync(fd, bytes, length, bytes.length - length, length);
            if (n === 0) break;
            length += n;
        }
        if (length !== info.size) throw invalid();
        return bytes.subarray(0, length);
    } finally {
        fs.closeSync(fd);
    }
}

function checkedBytes(file, expected) {
    if (!boundedBytes(file, expected.length).equals(expected)) {
        throw new ContractError("OS_BACKUP_READBACK", "The staged copy could not be verified; it was not published.");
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
    const content = JSON.stringify(payload);
    if (Buffer.byteLength(content) > MAX_PAYLOAD_BYTES) throw invalid();
    const checksum = sha256(content);
    writeNewFile(target, `{"sha256":"${checksum}","payload":${content}}\n`);
    return { checksum };
}

function readBackup(file) {
    let outer;
    try { outer = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(boundedBytes(file, MAX_FILE_BYTES))); }
    catch (error) {
        if (error instanceof SyntaxError || error.code === "ERR_ENCODING_INVALID_ENCODED_DATA") throw invalid();
        throw error;
    }
    const { payload, sha256: checksum } = outer ?? {};
    if (!outer || Object.keys(outer).length !== 2 || !Object.hasOwn(outer, "sha256") || !Object.hasOwn(outer, "payload") ||
        payload?.bundleVersion !== 1 || !Object.hasOwn(payload, "packages") || !Object.hasOwn(payload, "tasks") ||
        Object.keys(payload).some(key => !["bundleVersion", "packages", "tasks", "notes"].includes(key)) ||
        typeof checksum !== "string" || !/^[a-f0-9]{64}$/.test(checksum) || sha256(JSON.stringify(payload)) !== checksum) throw invalid();
    const packages = catalog.migrate(payload.packages);
    const tasks = queue.verify(payload.tasks);
    const catalogLine = `${JSON.stringify(packages)}\n`;
    const taskLine = `${JSON.stringify(tasks)}\n`;
    if (Buffer.byteLength(catalogLine) > catalog.MAX_BYTES || Buffer.byteLength(taskLine) > queue.MAX_BYTES) throw invalid();
    noActiveTasks(tasks);
    const note = payload.notes === undefined ? null : notes.checked(payload.notes);
    const noteLine = note === null ? null : `${JSON.stringify(note)}\n`;
    const summary = { bundleVersion: 1, checksum, contents: {
        catalogVersion: payload.packages.schemaVersion, queueVersion: payload.tasks.schemaVersion, notesVersion: note?.schemaVersion ?? null
    } };
    return { catalogLine, taskLine, noteLine, summary };
}

function restoreBackup(parent, file) {
    const snapshot = readBackup(file);
    const root = fs.mkdtempSync(path.join(parent, "agent-os-restored-"));
    try {
        // Reserve a new directory; never write into a live or named old store.
        const mode = { mode: 0o600, fsync: true, syncDir: true };
        const marker = restoreMarker(root);
        AtomicFile.writeFile(marker, "1\n", mode);
        const files = [["catalog.json", snapshot.catalogLine], ["tasks.json", snapshot.taskLine], ["notes.json", snapshot.noteLine]]
            .filter(([, content]) => content !== null).map(([name, content]) => [path.join(root, name), Buffer.from(content)]);
        for (const [target, bytes] of files) AtomicFile.writeFile(target, bytes, mode);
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
