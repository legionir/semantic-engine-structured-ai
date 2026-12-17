"use strict";

const fs = require("fs");
const path = require("path");
const AtomicFile = require("../persistence/AtomicFile");
const RunLock = require("../persistence/RunLock");
const { ContractError } = require("./Contracts");
const { requireReady } = require("./StoreGuard");

const MAX_TEXT_BYTES = 16 * 1024;
const MAX_FILE_BYTES = 6 * MAX_TEXT_BYTES + 1024;
const blank = () => ({ schemaVersion: 1, revision: 0, text: "", updatedAt: null });
const bad = (code, message) => new ContractError(code, message);
const validText = text => typeof text === "string" && Buffer.byteLength(text, "utf8") <= MAX_TEXT_BYTES;
const validRevision = n => Number.isSafeInteger(n) && n >= 0 && n < Number.MAX_SAFE_INTEGER;

function checked(note) {
    if (!note || note.schemaVersion !== 1 || !validRevision(note.revision) || !validText(note.text) ||
        (note.revision === 0 ? (note.updatedAt !== null || note.text !== "") : (!Number.isSafeInteger(note.updatedAt) || note.updatedAt < 0))) {
        throw bad("OS_NOTES_CORRUPT", "The Notes store is invalid; it was not changed.");
    }
    const { schemaVersion, revision, text, updatedAt } = note;
    return { schemaVersion, revision, text, updatedAt };
}

function decode(bytes) {
    try {
        return checked(JSON.parse(bytes.toString("utf8")));
    } catch (error) {
        if (error instanceof SyntaxError) throw bad("OS_NOTES_CORRUPT", "The Notes store is invalid; it was not changed.");
        throw error;
    }
}

function read(root) {
    requireReady(root);
    let file;
    try {
        file = fs.openSync(path.join(root, "notes.json"), "r");
    } catch (error) {
        if (error.code === "ENOENT") return blank();
        throw error;
    }
    try {
        const info = fs.fstatSync(file);
        if (!info.isFile() || info.size > MAX_FILE_BYTES) throw bad("OS_NOTES_CORRUPT", "The Notes store is invalid; it was not changed.");
        const bytes = Buffer.alloc(info.size + 1);
        let length = 0;
        while (length < bytes.length) {
            const n = fs.readSync(file, bytes, length, bytes.length - length, length);
            if (!n) break;
            length += n;
        }
        if (info.size !== length) throw bad("OS_NOTES_CORRUPT", "The Notes store changed while it was being read.");
        return decode(bytes.subarray(0, length));
    } finally {
        fs.closeSync(file);
    }
}

function save(root, input) {
    requireReady(root);
    if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).length !== 2 || !Object.hasOwn(input, "text") || !Object.hasOwn(input, "revision") ||
        !validRevision(input.revision) || !validText(input.text)) {
        throw bad("OS_NOTES_INVALID", "Supply an expected revision and a note no larger than 16 KiB.");
    }
    if (!fs.statSync(root).isDirectory()) throw bad("OS_NOTES_UNAVAILABLE", "The Notes directory is not ready.");
    const release = RunLock.acquire(root, { owner: "agent-os-notes" });
    try {
        const current = read(root);
        if (current.revision !== input.revision) throw bad("OS_NOTES_CONFLICT", "The note changed; reload before saving.");
        const text = input.text.replace(/\r\n?/g, "\n");
        if (current.text === text) return current;
        const next = checked({ schemaVersion: 1, revision: current.revision + 1, text, updatedAt: Date.now() });
        AtomicFile.writeFile(path.join(root, "notes.json"), JSON.stringify(next) + "\n", { mode: 0o600, fsync: true, syncDir: true });
        return next;
    } finally {
        release();
    }
}

module.exports = { checked, read, save, MAX_FILE_BYTES };
