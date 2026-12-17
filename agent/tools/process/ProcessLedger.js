"use strict";

/*
|--------------------------------------------------------------------------
| Process ledger (roadmap P1-07: orphan cleanup)
|--------------------------------------------------------------------------
|
| A background process (process_start, a dev server, a watcher) is started
| in its own process group, so it outlives the runtime if the runtime is
| killed: after `kill -9` or an out-of-memory kill, nothing stops it any
| more and it keeps holding memory and ports on a small server.
|
| Every running background process is written to
| <data home>/processes.json.d/ as a runtime-owned entry, removed on exit. On the next
| start, sweep() stops what is still alive from that list. A pid can be
| reused by an unrelated process, so on Linux a process is stopped only
| when its start time (/proc/<pid>/stat) still matches the one recorded;
| elsewhere the entry is reported and dropped, never killed blind.
|--------------------------------------------------------------------------
*/

const fs = require("fs");
const path = require("path");
const { randomUUID, createHash } = require("crypto");

const AtomicFile = require("../../persistence/AtomicFile");
const runtimeId = randomUUID();


function ledgerFile() {

    return path.join(
        require("../../projects/ProjectStore").resolveDataHome(),
        "processes.json"
    );
}


function directory() {
    return `${ledgerFile()}.d`;
}


function entryFile(id) {
    const key = createHash("sha256").update(String(id)).digest("hex");
    return path.join(directory(), `${runtimeId}-${key}.json`);
}


function readJson(file) {
    try {
        return JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
        return null;
    }
}


function* entries() {
    const prior = readJson(ledgerFile())?.processes;
    if (prior && typeof prior === "object") {
        for (const [key, entry] of Object.entries(prior)) yield { key, entry, file: null };
    }
    let names;
    try {
        names = fs.readdirSync(directory());
    } catch (error) {
        if (error.code !== "ENOENT") report(error);
        return;
    }
    for (const name of names) {
        if (!/^[a-f0-9-]{36}-[a-f0-9]{64}\.json$/.test(name)) continue;
        const file = path.join(directory(), name);
        const entry = readJson(file);
        if (entry && typeof entry === "object") yield { key: `${entry.owner_pid}:${entry.id}`, entry, file };
    }
}


function read() {
    return Object.fromEntries(Array.from(entries(), ({ key, entry }) => [key, entry]));
}


function report(error) {
    require("../../runtime/LogStore").logs.warn("process", `the process ledger could not be updated: ${error.message}`);
}


/* field 22 of /proc/<pid>/stat: start time in clock ticks since boot */
function startTicks(pid) {

    if (process.platform !== "linux" || !Number.isInteger(pid)) {
        return null;
    }

    try {

        const text = fs.readFileSync(`/proc/${pid}/stat`, "utf8");

        /* the command name is in parentheses and may itself contain spaces */
        const fields = text.slice(text.lastIndexOf(")") + 2).split(" ");

        return fields[19] || null;

    } catch {
        return null;
    }
}


function alive(pid) {

    try {
        process.kill(pid, 0);
        return true;
    } catch (error) {
        return error.code === "EPERM";
    }
}


/* this runtime's own entries carry its pid, so a sweep never stops them */
function record(session, options = {}) {

    if (!session || !Number.isInteger(session.pid)) {
        return;
    }

    const entry = {
        owner_pid: process.pid,
        id: session.id,
        pid: session.pid,
        group: options.group === true,
        start: startTicks(session.pid),
        command: String(session.command || "").slice(0, 200),
        project_id: session.project_id || null,
        started_at: new Date(session.started_at || Date.now()).toISOString()
    };

    try {
        fs.mkdirSync(directory(), { recursive: true, mode: 0o700 });
        AtomicFile.writeFile(entryFile(session.id), `${JSON.stringify(entry)}\n`, { mode: 0o600 });
    } catch (error) {
        report(error);
    }
}


function forget(session) {

    if (!session) {
        return;
    }

    try {
        fs.rmSync(entryFile(session.id), { force: true });
    } catch (error) {
        report(error);
    }
}


/*
| Stops what a runtime that is no longer running left behind. Entries of
| a runtime that is still alive (another console on the same data home)
| are left alone.
*/
function sweep(options = {}) {

    const priorRemoved = [];
    const killImpl = options.killImpl || ((pid, signal) => process.kill(pid, signal));
    const stopped = [];
    const skipped = [];


    for (const { key, entry, file } of entries()) {

        if (!entry || !Number.isSafeInteger(entry.owner_pid) || entry.owner_pid < 1 ||
            !Number.isSafeInteger(entry.pid) || entry.pid < 1 || alive(entry.owner_pid)) {
            continue;
        }

        if (file) {
            /* Claim this orphan's immutable record exactly once. A concurrent
               writer or sweep for another record cannot clobber this one. */
            try {
                fs.unlinkSync(file);
            } catch (error) {
                if (error.code !== "ENOENT") report(error);
                continue;
            }
        } else {
            priorRemoved.push(key);
        }

        if (!alive(entry.pid)) {
            continue;
        }

        const now = startTicks(entry.pid);

        if (!entry.start || !now || now !== entry.start) {

            skipped.push({ ...entry, reason: now ? "pid reused by another process" : "cannot verify the process" });
            continue;
        }

        try {

            killImpl(entry.group ? -entry.pid : entry.pid, "SIGKILL");
            stopped.push(entry);

        } catch (error) {

            skipped.push({ ...entry, reason: error.code || error.message });
        }
    }

    if (priorRemoved.length > 0) {
        /* Read-only compatibility for prior live owners. Never write new
           records into the old shared JSON. */
        const processes = readJson(ledgerFile())?.processes;
        if (processes && typeof processes === "object") {
            for (const key of priorRemoved) delete processes[key];
            try {
                AtomicFile.writeFile(ledgerFile(), `${JSON.stringify({ processes })}\n`, { mode: 0o600 });
            } catch (error) {
                report(error);
            }
        }
    }

    return { stopped, skipped };
}


module.exports = {
    ledgerFile,
    read,
    record,
    forget,
    sweep,
    startTicks
};
