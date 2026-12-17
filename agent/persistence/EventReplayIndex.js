"use strict";

const fs = require("node:fs");
const path = require("node:path");
const readline = require("node:readline");
const { setImmediate: yieldLoop } = require("node:timers/promises");

const maxIndexedDays = 365;
const maxRunsPerDay = 1024;
const maxActiveReplays = 8;
const daysCache = new Map();
let activeReplays = 0;

/* The JSONL files remain the source of truth. Read one line at a time,
   and periodically yield even when the next line is already buffered. */
async function scan(file, consume) {
    let handle;
    try {
        handle = await fs.promises.open(file, "r");
    } catch (error) {
        if (error.code === "ENOENT") return false;
        throw error;
    }
    try {
        const input = handle.createReadStream({ autoClose: false, encoding: "utf8" });
        const lines = readline.createInterface({ input, crlfDelay: Infinity });
        try {
            let count = 0;
            for await (const line of lines) {
                if (++count % 512 === 0) await yieldLoop();
                let event;
                try {
                    event = JSON.parse(line);
                } catch {
                    /* Same compatibility rule as the synchronous store reader. */
                    continue;
                }
                if (event && typeof event === "object") consume(event);
            }
        } finally {
            lines.close();
            input.destroy();
        }
    } finally {
        await handle.close();
    }
    return true;
}

async function signature(file) {
    try {
        const s = await fs.promises.stat(file, { bigint: true });
        return `${s.dev}:${s.ino}:${s.size}:${s.mtimeNs}:${s.ctimeNs}`;
    } catch (error) {
        if (error.code === "ENOENT") return null;
        throw error;
    }
}

async function replayRuns(directory, runIds) {
    const requested = new Set(runIds);
    if (!requested.size) return [];
    let names;
    try {
        names = await fs.promises.readdir(directory);
    } catch (error) {
        if (error.code === "ENOENT") return [];
        throw error;
    }
    const result = [];
    const take = event => {
        if (requested.has(event.run_id)) result.push(event);
    };
    for (const name of names.filter(name => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(name)).sort()) {
        const file = path.join(directory, name);
        const before = await signature(file);
        if (!before) continue;
        const indexed = daysCache.get(file);
        if (indexed?.signature === before) {
            daysCache.delete(file);
            daysCache.set(file, indexed);
            for (const id of requested) {
                if (!indexed.runs.has(id)) continue;
                await scan(file, take);
                break;
            }
            continue;
        }
        const runs = new Set();
        let complete = true;
        if (!await scan(file, event => {
            take(event);
            if (complete && typeof event.run_id === "string") {
                runs.add(event.run_id);
                if (runs.size > maxRunsPerDay) {
                    complete = false;
                    runs.clear();
                }
            }
        })) continue;
        if (!complete || before !== await signature(file)) continue;
        if (daysCache.size >= maxIndexedDays && !daysCache.has(file)) daysCache.delete(daysCache.keys().next().value);
        daysCache.set(file, { signature: before, runs });
    }
    return result;
}

module.exports = async function replayWithBudget(directory, runIds) {
    if (activeReplays >= maxActiveReplays) {
        const error = new Error("Too many conversations are being opened; try again shortly.");
        error.status = 503;
        throw error;
    }
    activeReplays++;
    try {
        return await replayRuns(directory, runIds);
    } finally {
        activeReplays--;
    }
};
