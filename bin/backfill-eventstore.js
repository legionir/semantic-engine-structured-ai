#!/usr/bin/env node

"use strict";

/*
|--------------------------------------------------------------------------
| Event store backfill
|--------------------------------------------------------------------------
|
| One-time migration helper. Before the event store existed, a session's
| events were kept only in its file (and capped), and runs could not be
| attributed by run_id. This reads every stored session under
| <workspace>/.agent/sessions, reconstructs a run_id for each event from the
| run:start boundaries (by seq), and writes them into the event store with
| the correlation envelope, deduped on (run_id, seq).
|
| Usage:
|   node bin/backfill-eventstore.js [--workspace <dir>]
|--------------------------------------------------------------------------
*/

const fs = require("fs");
const path = require("path");
const EventStore = require("../agent/persistence/EventStoreRepository");

let workspace =
    require("../agent/config").get("WORKSPACE_ROOT") ||
    process.cwd();

for (let i = 2; i < process.argv.length; i++) {

    if (process.argv[i] === "--workspace") {
        workspace = process.argv[++i];
    }
}

const root = path.resolve(workspace, ".agent");
const sessionsDir = path.join(root, "sessions");


function keyOf(event) {
    return JSON.stringify([event.run_id || null, event.run_id ? null : event.backfill_session, event.seq]);
}


function existingKeys() {
    const keys = new Set();
    for (const day of EventStore.listDays(root)) {
        for (const event of EventStore.eachEvent(day, root)) {
            if (event && typeof event === "object") keys.add(keyOf(event));
        }
    }
    return keys;
}


async function main() {

    if (!fs.existsSync(sessionsDir)) {

        console.error(`No sessions directory at ${sessionsDir}`);
        process.exit(1);
    }

    const keys = existingKeys();
    let added = 0;
    let skipped = 0;

    for (const name of fs.readdirSync(sessionsDir)) {

        if (!/^s-.*\.json$/.test(name)) {
            continue;
        }

        const file = path.join(sessionsDir, name);
        let session;

        try {

            session = JSON.parse(fs.readFileSync(file, "utf8"));

        } catch {

            console.error(`Skipping corrupt session ${name}`);
            continue;
        }

        const events = Array.isArray(session.events) ? session.events : [];

        if (events.length === 0) {
            continue;
        }

        /* sort by seq so run:start boundaries are meaningful */
        const sorted = events.filter(event => event && Number.isSafeInteger(event.seq) && typeof event.type === "string")
            .sort((a, b) => a.seq - b.seq);

        let current = null;
        for (const event of sorted) {
            const explicit = typeof event.run_id === "string" && event.run_id ? event.run_id : null;
            if (event.type === "run:start") current = explicit || `legacy-${name}-${event.seq}`;
            const run_id = explicit || current;
            if ((event.type === "run:end" || event.type === "run:error") && run_id === current) current = null;

            const enriched = {
                ...event,
                run_id,
                ...(!run_id ? { backfill_session: name } : {}),
                turn_id: event.turn_id || null,
                scope: event.scope || event.agent || null,
                iteration: event.iteration ?? null
            };

            const key = keyOf(enriched);

            if (keys.has(key)) {
                skipped++;
                continue;
            }

            if (!await EventStore.appendToRoot(enriched, root)) {
                throw new Error(`could not append event ${event.seq} from ${name}`);
            }
            keys.add(key);
            added++;
        }
    }

    console.log(`Backfill complete: ${added} event(s) added, ${skipped} skipped (already present).`);
}


main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
});
