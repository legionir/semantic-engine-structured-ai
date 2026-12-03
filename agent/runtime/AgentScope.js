"use strict";

/*
|--------------------------------------------------------------------------
| One scope per sub-agent of a turn
|--------------------------------------------------------------------------
|
| A sub-agent's scope was "<name>#<depth>". Two delegations to the same
| agent in one turn — side by side, or one after the other — then shared
| it, and the console (which keys a model response and its tool calls by
| turn | scope | iteration) merged them: interleaved thinking with the same
| title, and each execution block drawn twice.
|
| The first instance of an agent at a depth keeps "<name>#<depth>"; the
| next ones in the same turn are "<name>#<depth>.2", ".3" ... so the
| "#<depth>" readers (role by depth, agent name for MCP rules) still parse.
|
|   claim(run, name, depth)  the next free scope for that agent in the turn
|   assign(item, scope)      remember the scope claimed for a delegation
|   of(item)                 the scope claimed for it, or null
|   nameOf(scope)            the agent's name ("implementation"), or the scope
|   depthOf(scope)           its depth (1, 2 ...), or null for main_agent
*/

const claimed = new WeakMap();


function claim(run, name, depth) {

    const base = `${name}#${depth}`;

    if (!run || typeof run !== "object") return base;

    /* counted per turn: a new turn starts again at "<name>#<depth>" */
    const turn = run.turnId || run.turn_id || null;

    if (!run.scopeCounts || run.scopeCounts.turn !== turn) run.scopeCounts = { turn, counts: new Map() };

    const counts = run.scopeCounts.counts;
    const next = (counts.get(base) || 0) + 1;

    counts.set(base, next);
    return next === 1 ? base : `${base}.${next}`;
}


function assign(item, scope) {

    if (item && typeof item === "object") claimed.set(item, scope);
    return scope;
}


function of(item) {

    return (item && typeof item === "object" && claimed.get(item)) || null;
}


const SCOPE = /^(.*)#(\d+)(?:\.\d+)?$/;


function nameOf(scope) {

    const match = SCOPE.exec(String(scope || ""));
    return match ? match[1] : String(scope || "");
}


function depthOf(scope) {

    const match = SCOPE.exec(String(scope || ""));
    return match ? Number(match[2]) : null;
}


module.exports = { claim, assign, of, nameOf, depthOf };
