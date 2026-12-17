"use strict";

/*
|--------------------------------------------------------------------------
| Run lock (plan D2)
|--------------------------------------------------------------------------
|
| One process at a time runs the agent on a project's data: the server and
| a CLI started on the same project would otherwise both append to the same
| session, journal and event store. While a run is active its process holds
| `<data root>/run.lock` ({pid, host, owner, acquired_at}).
|
| - Re-entrant inside one process: the server's concurrent runs on one
|   project share the lock (counted) and the last one out removes it.
| - After abnormal exit, stop every runtime sharing the data root before
|   manually removing its leftover run.lock. No automatic stale takeover.
| - Another live process holding it: acquire() throws RUN_LOCKED with
|   "in use by pid N".
|--------------------------------------------------------------------------
*/

const fs = require("fs");
const os = require("os");
const crypto = require("crypto");
const path = require("path");
const BestEffort = require("../runtime/BestEffort");

const LOCK_NAME = "run.lock";
const held = new Map(); /* canonical root -> owner and hold count */


function lockFile(root) {

    return path.join(path.resolve(root), LOCK_NAME);
}


function read(root) {

    try {
        const lock = JSON.parse(fs.readFileSync(lockFile(root), "utf8"));
        return lock && Number.isInteger(lock.pid) ? lock : { pid: null };
    } catch (error) {
        return error.code === "ENOENT" ? null : { pid: null };
    }
}


class RunLockedError extends Error {

    constructor(root, lock) {
        super(`the project data at ${root} is ${lock.pid ? `in use by pid ${lock.pid}${lock.owner ? ` (${lock.owner})` : ""}` : "locked"}; wait for the owner or, after stopping all runtimes sharing this data root, remove a leftover run.lock manually`);
        this.name = "RunLockedError";
        this.code = "RUN_LOCKED";
        this.pid = lock.pid;
        this.root = root;
    }
}


/* Takes the lock for `root` (or joins this process's hold); returns release() */
function acquire(root, { owner = null } = {}) {

    fs.mkdirSync(root, { recursive: true });
    const resolved = fs.realpathSync(root);
    const existing = held.get(resolved);

    if (existing) {
        if (read(resolved)?.id !== existing.id) throw new RunLockedError(resolved, read(resolved) || {});
        existing.count++;
        return once(() => release(resolved));
    }

    const id = crypto.randomUUID();
    const temp = path.join(resolved, `.run-lock-${id}`);
    try {
        fs.writeFileSync(temp, `${JSON.stringify({
            id, pid: process.pid, host: os.hostname(), owner, acquired_at: new Date().toISOString()
        })}\n`, { flag: "wx", mode: 0o600 });
        /* Publish complete metadata with an exclusive link. Never automatically
           remove anyone else's lock, including corrupt or abandoned ones. */
        fs.linkSync(temp, lockFile(resolved));
        held.set(resolved, { id, count: 1 });
    } catch (error) {
        if (error.code === "EEXIST") throw new RunLockedError(resolved, read(resolved) || {});
        throw error;
    } finally {
        BestEffort.removeFile(temp);
    }

    return once(() => release(resolved));
}


/* Hold every data root through the outer operation, not only the model turn. */
function acquireRoots(roots, options) {
    const releases = [];
    const release = once(() => {
        for (const done of releases.reverse()) done();
    });
    try {
        for (const root of new Set(roots)) releases.push(acquire(root, options));
        return release;
    } catch (error) {
        release();
        throw error;
    }
}


function release(resolved) {

    const hold = held.get(resolved);
    if (!hold || --hold.count > 0) return;
    held.delete(resolved);
    if (read(resolved)?.id === hold.id) BestEffort.removeFile(lockFile(resolved));
}


function once(fn) {

    let done = false;
    return () => {
        if (done) return;
        done = true;
        fn();
    };
}


/* An exiting process leaves no lock behind for the roots it still holds */
process.once("exit", () => {
    for (const resolved of held.keys()) {
        held.get(resolved).count = 1;
        release(resolved);
    }
});


module.exports = {
    acquire,
    acquireRoots,
    read
};
