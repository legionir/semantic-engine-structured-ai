"use strict";

const settings = require("../config");


/*
|--------------------------------------------------------------------------
| Memory fold backoff
|--------------------------------------------------------------------------
|
| A fold that absorbed nothing (every summariser call failed) must not be
| retried on the very next turn: the same material would go to the same
| model and fail the same way, costing MEMORY_MAX_SUMMARY_CALLS requests
| per turn. After such a fold the scope skips folding for
| MEMORY_FOLD_BACKOFF_TURNS maintenance passes, or until the material it
| would fold no longer overlaps the material that failed (it was
| compacted away and new history took its place). A successful fold
| clears the backoff.
|--------------------------------------------------------------------------
*/

/* scopes remembered at once; the oldest is forgotten first */
function maxScopes() { return 200; }

const state = new Map();


function keyOf(runId, scope) {

    return `${runId || "-"}|${scope || "main_agent"}`;
}


/*
| Returns { skip: false } when a fold may run, or
| { skip: true, remaining } when the scope is backing off. Each skipped
| call counts as one turn.
*/

function check(runId, scope, materialIds) {

    const key = keyOf(runId, scope);
    const entry = state.get(key);

    if (!entry) {
        return { skip: false };
    }

    const overlaps = materialIds.some(id => entry.ids.has(id));

    if (entry.remaining <= 0 || !overlaps) {
        state.delete(key);
        return { skip: false, reason: overlaps ? "expired" : "material_changed" };
    }

    entry.remaining -= 1;

    return { skip: true, remaining: entry.remaining + 1 };
}


/* Records a failed fold; returns the number of turns it will wait. */
function recordFailure(runId, scope, materialIds) {

    const turns = Math.max(0, Number(settings.get("MEMORY_FOLD_BACKOFF_TURNS")) || 0);
    const key = keyOf(runId, scope);

    if (turns === 0) {
        state.delete(key);
        return 0;
    }

    if (state.size >= maxScopes() && !state.has(key)) {
        state.delete(state.keys().next().value);
    }

    state.set(key, { remaining: turns, ids: new Set(materialIds) });

    return turns;
}


function recordSuccess(runId, scope) {

    state.delete(keyOf(runId, scope));
}


function reset() {

    state.clear();
}


module.exports = {
    check,
    recordFailure,
    recordSuccess,
    reset
};
