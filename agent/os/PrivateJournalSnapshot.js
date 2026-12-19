"use strict";

// Private same-directory snapshot writes for unmounted fixture journals.
// The caller supplies only a fixed internal format, never user-selected paths.
const fs = require("node:fs");
const path = require("node:path");
const AtomicFile = require("../persistence/AtomicFile");
const RunLock = require("../persistence/RunLock");
const { requireReady } = require("./StoreGuard");
const equal = (a, b, keys) => keys.every(key => a[key] === b[key]);

function directoryId(root, bad) {
    const stat = fs.lstatSync(root, { bigint: true });
    if (!stat.isDirectory() || fs.realpathSync(root) !== root || !stat.ino ||
        (typeof process.getuid === "function" && (stat.uid !== BigInt(process.getuid()) || (stat.mode & 0o077n)))) throw bad();
    requireReady(root);
    return `${stat.dev}:${stat.ino}`;
}

function regular(stat, limit) {
    return stat.isFile() && stat.nlink === 1n && stat.size > 0n && stat.size <= BigInt(limit) &&
        (typeof process.getuid !== "function" || (stat.uid === BigInt(process.getuid()) && (stat.mode & 0o077n) === 0n));
}

function readState(file, id, { limit, check, bad }) {
    let first;
    try { first = fs.lstatSync(file, { bigint: true }); }
    catch (error) { if (error.code === "ENOENT") return null; throw error; }
    if (!regular(first, limit)) throw bad();
    const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0));
    try {
        const opened = fs.fstatSync(fd, { bigint: true });
        const keys = ["dev", "ino", "size", "mtimeNs", "ctimeNs"];
        if (!regular(opened, limit) || !equal(first, opened, keys)) throw bad();
        const buffer = Buffer.alloc(Number(opened.size) + 1);
        let length = 0;
        while (length < buffer.length) {
            const n = fs.readSync(fd, buffer, length, buffer.length - length, length);
            if (!n) break;
            length += n;
        }
        if (BigInt(length) !== opened.size || !equal(opened, fs.fstatSync(fd, { bigint: true }), keys)) throw bad();
        try { return check(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, length))), id); }
        catch { throw bad(); }
    } finally { fs.closeSync(fd); }
}

function withPrivateSnapshot(root, format, change) {
    const { filename, owner, limit, check, bad } = format;
    if (typeof root !== "string" || !path.isAbsolute(root)) throw bad();
    const id = directoryId(root, bad);
    const unlock = RunLock.acquire(root, { owner });
    try {
        if (id !== directoryId(root, bad)) throw bad();
        const file = path.join(root, filename);
        const old = readState(file, id, format);
        const next = change(old, id);
        if (next !== old) {
            const bytes = Buffer.from(`${JSON.stringify(check(next, id))}\n`);
            if (bytes.length > limit || id !== directoryId(root, bad)) throw bad();
            AtomicFile.writeFile(file, bytes, { mode: 0o600, fsync: true, syncDir: true });
        }
        return next;
    } finally { unlock(); }
}

module.exports = { withPrivateSnapshot };
