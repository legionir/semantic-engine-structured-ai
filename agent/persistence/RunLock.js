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
| - A lock whose pid is no longer alive (or is a zombie) is stale: it is
|   removed and taken over. A lock from another host is never taken over.
| - Another live process holding it: acquire() throws RUN_LOCKED with
|   "in use by pid N".
|--------------------------------------------------------------------------
*/

const fs = require("fs");
const os = require("os");
const path = require("path");
const BestEffort = require("../runtime/BestEffort");

const LOCK_NAME = "run.lock";
const held = new Map(); /* resolved root → hold count */


function isAlive(pid) {

    try {
        process.kill(pid, 0);
    } catch (error) {
        return error.code === "EPERM";
    }

    try {
        const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
        /* "pid (comm) S ...": a zombie (Z) is not running */
        return stat.slice(stat.lastIndexOf(")") + 2, stat.lastIndexOf(")") + 3) !== "Z";
    } catch {
        return true;
    }
}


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


function isStale(lock) {

    if (!lock || !Number.isInteger(lock.pid)) return true; /* unreadable */
    if (lock.host && lock.host !== os.hostname()) return false;
    return !isAlive(lock.pid);
}


class RunLockedError extends Error {

    constructor(root, lock) {
        super(`the project data at ${root} is in use by pid ${lock.pid}${lock.owner ? ` (${lock.owner})` : ""}; wait for that run to finish or stop it first`);
        this.name = "RunLockedError";
        this.code = "RUN_LOCKED";
        this.pid = lock.pid;
        this.root = root;
    }
}


/* Takes the lock for `root` (or joins this process's hold); returns release() */
function acquire(root, { owner = null } = {}) {

    const resolved = path.resolve(root);

    if (held.has(resolved)) {
        held.set(resolved, held.get(resolved) + 1);
        return once(() => release(resolved));
    }

    fs.mkdirSync(resolved, { recursive: true });

    for (let attempt = 0; attempt < 3; attempt++) {

        try {
            fs.writeFileSync(lockFile(resolved), `${JSON.stringify({
                pid: process.pid,
                host: os.hostname(),
                owner,
                acquired_at: new Date().toISOString()
            })}\n`, { flag: "wx" });
            held.set(resolved, 1);
            return once(() => release(resolved));
        } catch (error) {
            if (error.code !== "EEXIST") throw error;
        }

        const lock = read(resolved);

        if (lock && lock.pid === process.pid) {
            /* left by this process (e.g. an earlier hold that was not released) */
            held.set(resolved, 1);
            return once(() => release(resolved));
        }

        if (lock && !isStale(lock)) throw new RunLockedError(resolved, lock);

        try {
            fs.unlinkSync(lockFile(resolved));
        } catch (error) {
            if (error.code !== "ENOENT") throw error;
        }
    }

    throw new RunLockedError(resolved, read(resolved) || { pid: null });
}


function release(resolved) {

    const count = held.get(resolved) || 0;

    if (count > 1) {
        held.set(resolved, count - 1);
        return;
    }

    held.delete(resolved);

    const lock = read(resolved);

    if (lock && lock.pid === process.pid) {
        /* already removed: nothing left to release */
        BestEffort.removeFile(lockFile(resolved));
    }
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
        held.set(resolved, 1);
        release(resolved);
    }
});


module.exports = {
    LOCK_NAME,
    RunLockedError,
    acquire,
    read,
    isStale
};
