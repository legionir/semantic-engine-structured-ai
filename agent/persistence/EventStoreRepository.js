"use strict";

const fs = require("fs");
const path = require("path");

const settings = require("../config");
const dataRoot = require("../persistence/DataRoot");
const SchemaVersion = require("./SchemaVersion");
const EventRedactor = require("../events/EventRedactor");


/*
|--------------------------------------------------------------------------
| Event-store repository (EXECUTION_PLAN Phase 18)
|--------------------------------------------------------------------------
|
| Canonical event-store repository. Day files, JSONL lines and routing
| by project_id remain stable; truncated or corrupt lines are skipped.
|--------------------------------------------------------------------------
*/

/*
|--------------------------------------------------------------------------
| Event Store
|--------------------------------------------------------------------------
|
| The single source of truth for the runtime's event stream. Every event
| that is emitted on the bus is appended here once, with its correlation
| envelope (run_id, turn_id, scope, iteration). Everything else — the
| journal, the session events, the archive — is a projection of this one
| stream, so a run's full lifecycle can be reconstructed from a single
| place and the different log files no longer duplicate the same content.
|
| The store is append-only, one JSON object per line, one file per UTC day.
|--------------------------------------------------------------------------
*/

const STORE_VERSION = "1";
const pendingWrites = new Map();

/* P0-5: the store holds tool arguments and output, so it is private to
   the user (ignored on Windows) and secrets are masked before writing. */
const privateFileMode = 0o600;
const privateDirMode = 0o700;


function persistedLine(event) {

    return `${JSON.stringify(EventRedactor.redactSecrets(event))}\n`;
}


/* Phase 8: readers may name a root explicitly (a project dataRoot, a
   ToolContext); without one the in-scope run's project wins, then the
   legacy root — exactly the dataRoot resolution order of گام ۱. */
function storeRoot(root) {

    return path.join(dataRoot.resolveRoot(root), "eventstore");
}


/* Writers route by the event's identity instead of ambient context:
   an envelope carrying a REGISTERED project_id (modular scoped runs)
   lands in that project's central store; anything else — legacy events,
   synthetic projects, ids the registry does not know — keeps the
   historical root, which is also what keeps Phase 1-7 behavior
   bit-identical in legacy mode. */
function eventRoot(event) {

    if (event && typeof event === "object") {

        const scoped = dataRoot.dataRootForProjectId(event.project_id);

        if (scoped) {
            return scoped;
        }

    }

    return dataRoot.currentRoot();
}


function dayOf(at) {

    const date =
        at && !Number.isNaN(new Date(at).getTime())
            ? new Date(at)
            : new Date();

    return date.toISOString().slice(0, 10);
}


function fileFor(at, root) {

    return path.join(storeRoot(root), `${dayOf(at)}.jsonl`);
}


function append(event) {

    if (!event || typeof event.type !== "string") {
        return null;
    }

    if (settings.get("EVENTSTORE_ENABLED") !== true) {
        return null;
    }

    /* plan S5: as appendQueued, the require-time registry load is not stored */
    if (event.type === "registry:loaded" && !event.forced) {
        return null;
    }

    try {

        const root = eventRoot(event);

        fs.mkdirSync(storeRoot(root), { recursive: true, mode: privateDirMode });

        fs.appendFileSync(
            fileFor(event.at, root),
            persistedLine(event),
            { encoding: "utf8", mode: privateFileMode }
        );

        return true;

    } catch (error) {

        /* An event store must never break the work it observes. */
        return false;
    }
}


async function appendQueued(event) {
    if (!event || typeof event.type !== "string") return false;
    if (settings.get("EVENTSTORE_ENABLED") !== true) return false;
    /* plan S5: loading the registries at require time is not worth a
       file; only an operator's forced reload is recorded */
    if (event.type === "registry:loaded" && !event.forced) return false;

    const root = eventRoot(event);
    const file = fileFor(event.at, root);
    /* Redacted now, so a later mutation of the event cannot change
       what is written and the secret never waits in the queue. */
    let line;
    try {
        line = persistedLine(event);
    } catch {
        return false;
    }
    const previous = pendingWrites.get(file) || Promise.resolve();
    const next = previous
        .then(async () => {
            await fs.promises.mkdir(storeRoot(root), { recursive: true, mode: privateDirMode });
            await fs.promises.appendFile(
                file,
                line,
                { encoding: "utf8", mode: privateFileMode }
            );
            return true;
        })
        .catch(() => false);

    pendingWrites.set(file, next);
    void next.finally(() => {
        if (pendingWrites.get(file) === next) pendingWrites.delete(file);
    });
    return next;
}


async function flush() {
    await Promise.all([...pendingWrites.values()]);
}


/*
| Re-read every stored event for a day and run it through a matcher, so a
| caller can filter by run_id, scope or seq without loading a whole file
| into memory.
*/

function readDay(at) {

    const file = fileFor(at);

    if (!fs.existsSync(file)) {
        return [];
    }

    const events = [];

    for (const line of fs.readFileSync(file, "utf8").split("\n")) {

        if (line.trim() === "") {
            continue;
        }

        try {

            events.push(JSON.parse(line));

        } catch {

            /* skip a corrupt line rather than killing the read */
        }
    }

    return events;
}


function query({
    run_id = null,
    turn_id = null,
    scope = null,
    seq_from = null,
    seq_to = null,
    types = null,
    date = null,
    date_from = null,
    date_to = null,
    root = null
} = {}) {

    const result = [];

    /* Resolve the set of day files to scan: an explicit date, a range, or
       every stored day. Without date filters, the whole store is scanned so
       the store can act as the historical source of truth, not just today. */
    let days;

    if (date !== null) {
        days = [dayOf(new Date(date))];
    } else if (date_from !== null || date_to !== null) {
        const start = dayOf(new Date(date_from || date_to));
        const end = dayOf(new Date(date_to || date_from));
        days = enumerateDays(start, end);
    } else {
        days = listDays(root);
    }

    const typeSet =
        Array.isArray(types)
            ? new Set(types)
            : null;

    for (const day of days) {

        for (const event of readDay(day, root)) {

            if (run_id !== null && event.run_id !== run_id) {
                continue;
            }

            if (turn_id !== null && event.turn_id !== turn_id) {
                continue;
            }

            if (scope !== null && event.scope !== scope) {
                continue;
            }

            if (seq_from !== null && (event.seq ?? 0) < seq_from) {
                continue;
            }

            if (seq_to !== null && (event.seq ?? 0) > seq_to) {
                continue;
            }

            if (typeSet && !typeSet.has(event.type)) {
                continue;
            }

            result.push(event);
        }
    }

    return result;
}


/*
| readDay expects a day key (YYYY-MM-DD); a plain timestamp/date also works
| because fileFor derives the day. To keep the query loop clear we read by
| explicit day keys.
*/

function readDay(day, root) {

    const file =
        typeof day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(day)
            ? path.join(storeRoot(root), `${day}.jsonl`)
            : fileFor(day, root);

    if (!fs.existsSync(file)) return [];

    const events = [];
    const fd = fs.openSync(file, "r");
    const buffer = Buffer.allocUnsafe(64 * 1024);
    let carry = "";

    try {
        for (;;) {
            const bytes = fs.readSync(fd, buffer, 0, buffer.length, null);
            if (bytes === 0) break;

            carry += buffer.subarray(0, bytes).toString("utf8");
            const lines = carry.split("\n");
            carry = lines.pop() || "";

            for (const line of lines) {
                if (!line.trim()) continue;
                try {
                    events.push(JSON.parse(line));
                } catch {
                    /* skip a corrupt line rather than killing the read */
                }
            }
        }

        if (carry.trim()) {
            try {
                events.push(JSON.parse(carry));
            } catch {
                /* skip a truncated/corrupt final line */
            }
        }
    } finally {
        fs.closeSync(fd);
    }

    return events;
}

function enumerateDays(start, end) {

    const days = [];

    const cursor = new Date(`${start}T00:00:00Z`);
    const stop = new Date(`${end}T00:00:00Z`);

    if (stop < cursor) {
        return [];
    }

    while (cursor <= stop) {

        days.push(cursor.toISOString().slice(0, 10));

        cursor.setUTCDate(cursor.getUTCDate() + 1);
    }

    return days;
}


function listDays(root) {

    if (!fs.existsSync(storeRoot(root))) {
        return [];
    }

    return fs.readdirSync(storeRoot(root))
        .filter(name => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(name))
        .map(name => name.replace(/\.jsonl$/, ""))
        .sort();
}


function attach(bus) {

    if (bus === undefined || bus === null) {
        return false;
    }

    bus.on("event", appendQueued);

    return true;
}


function detach(bus) {

    if (bus === undefined || bus === null) {
        return false;
    }

    bus.off("event", appendQueued);

    return true;
}


module.exports = {
    STORE_VERSION,
    storeRoot,
    dayOf,
    fileFor,
    append,
    appendQueued,
    flush,
    readDay,
    query,
    listDays,
    attach,
    detach
};
