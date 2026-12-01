"use strict";

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const BestEffort = require("../runtime/BestEffort");


/*
|--------------------------------------------------------------------------
| Atomic file writes (EXECUTION_PLAN Phase 18, plan D1)
|--------------------------------------------------------------------------
|
| Whole-file replaces go through a sibling temp file and rename, so a
| crash mid-write cannot leave a truncated JSON document on the real
| path. The original file stays readable until rename succeeds. Temp
| files live next to the target so rename stays on one filesystem.
|
| Every temp name is unique (pid + random), so two writers never share
| one. writeFileAsync also queues the writes to one path inside this
| process: they land in the order they were asked for, and the last one
| wins, instead of racing for the rename.
|
| Options (or an encoding string): encoding, mode (a private file, e.g.
| 0o600, applied to the temp file and kept by the rename), fsync (default
| true) and syncDir (fsync the directory after the rename).
|
| Append-only JSONL (journal, eventstore, archive segments) is not
| rewritten this way: a truncated last line is skipped on read, which
| is the historical contract.
|--------------------------------------------------------------------------
*/


function optionsOf(options) {

    const value = typeof options === "string" ? { encoding: options } : options || {};

    return {
        encoding: value.encoding || "utf8",
        mode: value.mode,
        fsync: value.fsync !== false,
        syncDir: value.syncDir === true
    };
}


function tempPathFor(filePath) {

    return `${filePath}.tmp-${process.pid}-${crypto.randomBytes(6).toString("hex")}`;
}


function bytesOf(content, encoding) {

    return Buffer.isBuffer(content) ? content : Buffer.from(String(content), encoding);
}


function syncDirectory(dir) {

    let descriptor = null;

    try {
        descriptor = fs.openSync(dir, "r");
        fs.fsyncSync(descriptor);
    } catch {
        /* directory fsync is not supported on every platform */
    } finally {
        if (descriptor !== null) {
            try {
                fs.closeSync(descriptor);
            } catch {
                /* already closed */
            }
        }
    }
}


function writeFile(filePath, content, options) {

    const { encoding, mode, fsync, syncDir } = optionsOf(options);

    fs.mkdirSync(path.dirname(filePath), { recursive: true });

    const tempPath = tempPathFor(filePath);

    try {

        const data = bytesOf(content, encoding);
        const fd = fs.openSync(tempPath, "wx", mode);

        try {
            let offset = 0;
            while (offset < data.length) {
                offset += fs.writeSync(fd, data, offset, data.length - offset);
            }
            if (mode !== undefined) {
                try {
                    fs.fchmodSync(fd, mode);
                } catch {
                    /* platforms without POSIX modes keep the default */
                }
            }
            if (fsync) fs.fsyncSync(fd);
        } finally {
            fs.closeSync(fd);
        }

        fs.renameSync(tempPath, filePath);

        if (syncDir) syncDirectory(path.dirname(filePath));

    } catch (error) {

        /* the temp file may never have been created */
        BestEffort.removeFile(tempPath);

        throw error;
    }
}


/* the last queued write of each path, so the next one waits for it */
const queues = new Map();


async function replace(filePath, content, options) {

    const { encoding, mode, fsync, syncDir } = optionsOf(options);

    await fs.promises.mkdir(path.dirname(filePath), { recursive: true });

    const tempPath = tempPathFor(filePath);

    try {

        const handle = await fs.promises.open(tempPath, "wx", mode);

        try {
            await handle.writeFile(bytesOf(content, encoding));
            if (mode !== undefined) {
                await handle.chmod(mode).catch(() => { /* no POSIX modes on this platform */ });
            }
            if (fsync) await handle.sync();
        } finally {
            await handle.close();
        }

        await fs.promises.rename(tempPath, filePath);

        if (syncDir) syncDirectory(path.dirname(filePath));

    } catch (error) {

        await fs.promises.unlink(tempPath).catch(() => { /* the temp file may never have been created */ });
        throw error;
    }
}


function writeFileAsync(filePath, content, options) {

    const key = path.resolve(filePath);
    const previous = queues.get(key) || Promise.resolve();
    const next = previous.catch(() => { /* an earlier write's failure is its caller's */ }).then(() => replace(filePath, content, options));

    queues.set(key, next);

    const forget = () => {
        if (queues.get(key) === next) queues.delete(key);
    };
    next.then(forget, forget);

    return next;
}


module.exports = {
    writeFile,
    writeFileAsync
};
