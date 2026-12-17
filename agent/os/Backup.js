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

const MAX_PAYLOAD_BYTES = 5 * 1024 * 1024 + notes.MAX_FILE_BYTES + 1024;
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
        // Exclusive publication keeps any existing backup intact.
        fs.linkSync(staged, target);
    } finally {
        fs.unlinkSync(staged);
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
    const fd = fs.openSync(file, "r");
    let outer;
    try {
        const info = fs.fstatSync(fd);
        if (!info.isFile() || info.size > MAX_FILE_BYTES) throw invalid();
        const bytes = Buffer.alloc(info.size + 1);
        const length = fs.readSync(fd, bytes, 0, bytes.length, 0);
        if (length !== info.size) throw invalid();
        outer = JSON.parse(bytes.toString("utf8", 0, length));
    } catch (error) {
        if (error instanceof SyntaxError) throw invalid();
        throw error;
    } finally {
        fs.closeSync(fd);
    }
    if (outer?.payload?.bundleVersion !== 1 || typeof outer.sha256 !== "string" || sha256(JSON.stringify(outer.payload)) !== outer.sha256) throw invalid();
    const packages = catalog.migrate(outer.payload.packages);
    const tasks = queue.verify(outer.payload.tasks);
    const catalogLine = `${JSON.stringify(packages)}\n`;
    const taskLine = `${JSON.stringify(tasks)}\n`;
    if (Buffer.byteLength(catalogLine) > 4 * 1024 * 1024 || Buffer.byteLength(taskLine) > 1024 * 1024) throw invalid();
    noActiveTasks(tasks);
    const noteLine = outer.payload.notes === undefined ? null : `${JSON.stringify(notes.checked(outer.payload.notes))}\n`;
    return { catalogLine, taskLine, noteLine, checksum: outer.sha256 };
}

function restoreBackup(parent, file) {
    const snapshot = readBackup(file);
    const root = fs.mkdtempSync(path.join(parent, "agent-os-restored-"));
    try {
        // Reserve a new directory; never write into a live or named old store.
        const mode = { mode: 0o600, fsync: true, syncDir: true };
        const marker = restoreMarker(root);
        AtomicFile.writeFile(marker, "1\n", mode);
        AtomicFile.writeFile(path.join(root, "catalog.json"), snapshot.catalogLine, mode);
        AtomicFile.writeFile(path.join(root, "tasks.json"), snapshot.taskLine, mode);
        if (snapshot.noteLine !== null) AtomicFile.writeFile(path.join(root, "notes.json"), snapshot.noteLine, mode);
        fs.unlinkSync(marker);
        catalog.read(root);
        queue.read(root);
        if (snapshot.noteLine !== null) notes.read(root);
        return { root, checksum: snapshot.checksum };
    } catch (error) {
        fs.rmSync(root, { recursive: true, force: true });
        throw error;
    }
}

module.exports = { exportBackup, restoreBackup };
