"use strict";

const settings = require("../config");
const { FIELDS } = require("../persistence/MemoryRepository");

function mergeLists(previous, incoming, limit) {

    const seen = new Map();

    for (
        const value
        of [...(previous || []), ...(incoming || [])]
    ) {

        if (typeof value !== "string") {
            continue;
        }

        const text = value.trim();

        if (text === "") {
            continue;
        }

        const key =
            text
                .toLowerCase()
                .replace(/\s+/g, " ")
                .slice(0, 160);

        seen.set(key, text);
    }

    const merged = [...seen.values()];

    return merged.length > limit
        ? merged.slice(merged.length - limit)
        : merged;
}


function mergeMemory(previous, incoming) {

    const limit =
        settings.get("MEMORY_MAX_ITEMS");

    const memory = {
        version: 1,

        updated_at: previous.updated_at,

        chunks_absorbed:
            (previous.chunks_absorbed || 0) + 1,

        provenance:
            Array.isArray(previous.provenance)
                ? previous.provenance.slice(-100)
                : [],

        item_provenance:
            Array.isArray(previous.item_provenance) &&
            settings.get("MEMORY_PROVENANCE_MAX_ITEMS") > 0
                ? previous.item_provenance.slice(
                    -settings.get("MEMORY_PROVENANCE_MAX_ITEMS")
                )
                : []
    };

    for (const field of FIELDS) {

        memory[field] =
            mergeLists(
                previous[field],
                incoming ? incoming[field] : [],
                limit
            );
    }

    return memory;
}


function itemKey(value) {

    return typeof value === "string"
        ? value.trim().toLowerCase().replace(/\s+/g, " ").slice(0, 160)
        : "";
}


function sameTask(task, finished) {

    const left = itemKey(task);
    const right = itemKey(finished);

    if (left === "" || right === "") {
        return false;
    }

    if (left === right) {
        return true;
    }

    /* "run the tests" finished as "run the tests (all green)" */
    const shorter = left.length <= right.length ? left : right;
    const longer = shorter === left ? right : left;

    return shorter.length >= 8 && longer.includes(shorter);
}


/*
| A fold reply is a delta: only new or changed items per field, tasks
| that finished in `done`, and optionally exact items to retire in
| `remove`. A reply that re-emits the whole memory still works, because
| mergeLists drops duplicates. Unknown keys and non-strings are ignored.
*/

function applyMemoryDelta(previous, delta) {

    const incoming = delta && typeof delta === "object" ? delta : {};
    const memory = mergeMemory(previous, incoming);

    const finished = Array.isArray(incoming.done) ? incoming.done : [];

    if (finished.length > 0 && Array.isArray(memory.open_tasks)) {
        memory.open_tasks = memory.open_tasks.filter(
            task => !finished.some(done => sameTask(task, done))
        );
    }

    const retired = new Set(
        (Array.isArray(incoming.remove) ? incoming.remove : [])
            .map(itemKey)
            .filter(key => key !== "")
    );

    if (retired.size > 0) {
        for (const field of FIELDS) {
            memory[field] = (memory[field] || [])
                .filter(item => !retired.has(itemKey(item)));
        }
    }

    return memory;
}


module.exports = { mergeLists, mergeMemory, applyMemoryDelta };
