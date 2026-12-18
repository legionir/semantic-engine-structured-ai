"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const { ContractError } = require("./Contracts");
const AtomicFile = require("../persistence/AtomicFile");

const privateMode = Object.freeze({ mode: 0o600, fsync: true, syncDir: true });
const sha256 = text => createHash("sha256").update(text).digest("hex");
const invalid = () => new ContractError("OS_BACKUP_INVALID", "Invalid Agent OS backup; nothing was restored.");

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
    } finally { fs.closeSync(fd); }
}

function checkedBytes(file, expected) {
    if (!boundedBytes(file, expected.length).equals(expected)) {
        throw new ContractError("OS_BACKUP_READBACK", "The staged copy could not be verified; it was not published.");
    }
}

function parseEnvelope(bytes, cap) {
    if (!Buffer.isBuffer(bytes) || bytes.length > cap) throw invalid();
    let outer;
    try { outer = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); }
    catch (error) {
        if (error instanceof SyntaxError || error.code === "ERR_ENCODING_INVALID_ENCODED_DATA") throw invalid();
        throw error;
    }
    const { payload, sha256: checksum } = outer ?? {};
    if (!outer || Object.keys(outer).length !== 2 || !Object.hasOwn(outer, "sha256") || !Object.hasOwn(outer, "payload") ||
        !payload || typeof payload !== "object" || Array.isArray(payload) ||
        typeof checksum !== "string" || !/^[a-f0-9]{64}$/.test(checksum) || sha256(JSON.stringify(payload)) !== checksum) throw invalid();
    return { payload, checksum };
}

function readEnvelope(file, cap, expectedFileSha256) {
    // Read the file once. The same bytes checked against the review are the
    // bytes parsed for restore, never a second path lookup after verification.
    const bytes = boundedBytes(file, cap);
    const fileSha256 = sha256(bytes);
    if (expectedFileSha256 !== undefined && expectedFileSha256 !== fileSha256) {
        throw new ContractError("OS_BACKUP_REVIEW", "This backup file does not match the file you verified. Verify it again before restoring.");
    }
    return { ...parseEnvelope(bytes, cap), fileSha256 };
}

function publishCheckedBytes(target, bytes, verify) {
    const staged = path.join(path.dirname(target), `.agent-os-backup-${randomUUID()}.tmp`);
    AtomicFile.writeFile(staged, bytes, privateMode);
    try {
        checkedBytes(staged, bytes);
        verify(staged);
        fs.linkSync(staged, target); // Never replace an older backup.
    } finally { fs.unlinkSync(staged); }
}

function publishBackup(target, payload, maxPayload, verify) {
    const text = JSON.stringify(payload);
    if (Buffer.byteLength(text) > maxPayload) throw invalid();
    const checksum = sha256(text);
    const bytes = Buffer.from(`{"sha256":"${checksum}","payload":${text}}\n`);
    publishCheckedBytes(target, bytes, verify);
    return { checksum };
}

module.exports = { checkedBytes, invalid, parseEnvelope, privateMode, publishBackup, publishCheckedBytes, readEnvelope };
