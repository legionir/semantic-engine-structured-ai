"use strict";

const { config: settings } = require("../../../agent");

/* Process-local, allowlisted counters only. This is not an event bus, log,
   durable receipt, scheduler or externally reachable diagnostics endpoint. */
const MAX_COUNT = Number.MAX_SAFE_INTEGER;
const outcomes = ["start", "schedulerQueue", "projectQueue", "busy", "updating", "schedulerFull", "projectQueueFull"];
const observations = new WeakMap();
let dropped = 0;

function observe(shared, outcome) {
    try {
        if (settings.get("AGENT_OS_OBSERVE_PROJECT_ADMISSION") !== "1" || !outcomes.includes(outcome)) return;
        const key = shared.state;
        let counts = observations.get(key);
        if (!counts) {
            counts = Object.fromEntries(outcomes.map(name => [name, 0]));
            observations.set(key, counts);
        }
        counts[outcome] = Math.min(MAX_COUNT, counts[outcome] + 1);
    } catch {
        // Do not retain the failure itself: errors may contain private data.
        if (dropped < MAX_COUNT) dropped++;
    }
}

function snapshot(state) {
    if (settings.get("AGENT_OS_OBSERVE_PROJECT_ADMISSION") !== "1") return null;
    return Object.freeze({ schemaVersion: 1, source: "console-project-admission", dropped, counts: Object.freeze({
        ...Object.fromEntries(outcomes.map(name => [name, 0])), ...observations.get(state)
    }) });
}

module.exports = { observe, snapshot };
