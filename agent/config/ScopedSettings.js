"use strict";

const { coerce, BY_KEY } = require("./SettingsSchema");

/* Exact-project diagnostics never enumerate the general settings schema.
   These are bounded tunings that the legacy workspace already understood. */
const diagnosticKeys = Object.freeze([
    "AGENT_TEMPERATURE", "AGENT_VERBOSE", "KEEP_RECENT_EXCHANGES", "MAX_ITERATIONS", "MAX_PARALLEL_TOOLS"
]);
const sessionKeys = new Set([...diagnosticKeys, "MAX_RUN_MS", "MAX_TOTAL_AGENTS"]);

function canProjectUse(definition) {
    return Boolean(definition && !definition.secret && !definition.fixed && !definition.deploymentOnly && !definition.format);
}

function parse(key, value) {
    const definition = BY_KEY.get(key);
    if (!canProjectUse(definition)) return undefined;
    // Null or empty is absence; never let a malformed file reset earlier layers.
    if (value === null || value === undefined || (typeof value !== "string" && typeof value !== definition.type) ||
        (typeof value === "string" && !value.trim())) return undefined;
    try { return coerce(definition, value); }
    catch { return undefined; } // An invalid lower-layer value is never echoed.
}

function toSession(values) {
    const result = new Map();
    for (const [key, raw] of Object.entries(values || {})) {
        if (!sessionKeys.has(key)) continue;
        const value = parse(key, raw);
        if (value !== undefined) result.set(key, value);
    }
    return result;
}

function toDiagnosticProject(values) {
    const result = new Map();
    for (const key of diagnosticKeys) {
        if (!Object.hasOwn(values, key)) continue;
        const value = parse(key, values[key]);
        if (value !== undefined) result.set(key, value);
    }
    return result;
}

module.exports = { diagnosticKeys, canProjectUse, parse, toSession, toDiagnosticProject };
