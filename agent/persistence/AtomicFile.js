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

    /* directory fsync is not supported on every platform; a close that
       fails for the same reason is equally harmless here */
    try {
        const descriptor = fs.openSync(dir, "r");
        try {
            fs.fsyncSync(descriptor);
        } finally {
            fs.closeSync(descriptor);
        }
    } catch {
        /* reported nowhere: the write itself already succeeded */
    }
}


async function syncDirectoryAsync(dir) {
    await BestEffort.settle((async () => {
        const handle = await fs.promises.open(dir, "r");
        try {
            await handle.sync();
        } finally {
            await handle.close();
        }
    })());
}


/*
| On Windows a rename onto a file fails with EPERM/EACCES/EBUSY while any
| other handle has the target open (a reader, the indexer, an antivirus
| scan). Those are transient, so the rename is retried with a short
| backoff for up to ~3 s, as graceful-fs does; other errors and other
| platforms fail at once.
*/
function renameRetryable(error, attempt) {

    return process.platform === "win32" &&
        attempt < 12 &&
        Boolean(error) && ["EPERM", "EACCES", "EBUSY"].includes(error.code);
}


function renameDelay(attempt) {

    return Math.min(10 * 2 ** attempt, 500);
}


function renameSyncRetrying(from, to) {

    for (let attempt = 0; ; attempt++) {
        try {
            fs.renameSync(from, to);
            return;
        } catch (error) {
            if (!renameRetryable(error, attempt)) throw error;
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, renameDelay(attempt));
        }
    }
}


async function renameRetrying(from, to) {

    for (let attempt = 0; ; attempt++) {
        try {
            await fs.promises.rename(from, to);
            return;
        } catch (error) {
            if (!renameRetryable(error, attempt)) throw error;
            await new Promise(resolve => setTimeout(resolve, renameDelay(attempt)));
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
                /* platforms without POSIX modes keep the default */
                BestEffort.setMode(tempPath, mode);
            }
            if (fsync) fs.fsyncSync(fd);
        } finally {
            fs.closeSync(fd);
        }

        const revision = options?.returnRevision === true ? fs.lstatSync(tempPath, { bigint: true }) : undefined;
        renameSyncRetrying(tempPath, filePath);

        if (syncDir) syncDirectory(path.dirname(filePath));
        return revision;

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
                /* no POSIX modes on this platform: the default stays */
                BestEffort.setMode(tempPath, mode);
            }
            if (fsync) await handle.sync();
        } finally {
            await handle.close();
        }

        await renameRetrying(tempPath, filePath);

        if (syncDir) await syncDirectoryAsync(path.dirname(filePath));

    } catch (error) {

        /* the temp file may never have been created */
        BestEffort.removeFile(tempPath);
        throw error;
    }
}


function writeFileAsync(filePath, content, options) {

    const key = path.resolve(filePath);
    const previous = queues.get(key) || Promise.resolve();
    /* an earlier write's failure is its caller's; this one only waits */
    const next = BestEffort.settle(previous).then(() => replace(filePath, content, options));

    queues.set(key, next);

    const forget = () => {
        if (queues.get(key) === next) queues.delete(key);
    };
    next.then(forget, forget);

    return next;
}


module.exports = {
    writeFile,
    writeFileAsync,
    _internal: { renameRetryable }
};
