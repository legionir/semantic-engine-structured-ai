"use strict";

const { read, manifestKey } = require("./PlatformStore");
const { activeLifecycleId, isLifecycleEvent, serviceCheckName } = require("./EventCatalog");
const { ContractError } = require("./Contracts");

const scopes = ["system", "user", "project"];
const scopeId = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const historyLimit = 20;

function invalid() {
    return new ContractError("OS_REGISTRY_QUERY_INVALID", "Use one recognized scope, a valid scope ID, a query up to 100 characters, and bounded paging.");
}

function queryOf({ scope, scopeId: id, q = "", offset = 0, limit = 20 } = {}) {
    if ((scope !== undefined && !scopes.includes(scope)) ||
        (id !== undefined && (!scope || scope === "system" || typeof id !== "string" || !scopeId.test(id))) ||
        typeof q !== "string" || q.length > 100 || !Number.isSafeInteger(offset) || offset < 0 || offset > 999_999 ||
        !Number.isInteger(limit) || limit < 1 || limit > 50) throw invalid();
    return { scope, id, term: q.trim().toLowerCase(), offset, limit };
}

// Existing offline operator read only. Never use this unscoped projection for web callers.
function registry(root, options) {
    const { scope, id, term, offset, limit } = queryOf(options);
    const { packages, events } = read(root);
    const matching = packages.filter(({ active }) => (!scope || active.scope.kind === scope) &&
        (id === undefined || active.scope.id === id) && (!term || active.id.includes(term) || active.name.toLowerCase().includes(term)));
    matching.sort((a, b) => {
        const x = a.active;
        const y = b.active;
        return Number(y.id === term) - Number(x.id === term) || x.id.localeCompare(y.id, "en-US") ||
            x.scope.kind.localeCompare(y.scope.kind, "en-US") || (x.scope.id || "").localeCompare(y.scope.id || "", "en-US");
    });
    const rows = matching.slice(offset, offset + limit);
    const histories = new Map(rows.map(row => [manifestKey(row.active), { events: [], truncated: false }]));
    const revisions = new Map();
    for (let i = events.length - 1; i >= 0; i--) {
        const event = events[i];
        const key = manifestKey({ id: event.payload.packageId, scope: event.scope });
        const history = histories.get(key);
        if (!history) continue;
        if (!revisions.has(key) && isLifecycleEvent(event)) revisions.set(key, event);
        if (history.events.length >= historyLimit) { history.truncated = true; continue; }
        const { version, policyVersion, capability, decision, reason } = event.payload;
        history.events.push({ id: event.id, name: event.name, at: event.at, version,
            ...(event.name === serviceCheckName ? { policyVersion, capability, decision, reason } : {}) });
    }
    return {
        schemaVersion: 1, storage: "catalog.json", total: matching.length,
        packages: rows.map(({ active, previous, enabled }) => ({ id: active.id, name: active.name, type: active.type,
            scope: active.scope, version: active.version, previousVersion: previous?.version ?? null,
            status: enabled === false ? "disabled" : "installed", lifecycleEventId: activeLifecycleId(revisions.get(manifestKey(active)), active.version),
            history: histories.get(manifestKey(active)) })),
        nextOffset: offset + rows.length < matching.length ? offset + rows.length : null
    };
}

function parseRegistryArgs(args) {
    const options = {};
    const flags = new Map([["--scope", "scope"], ["--scope-id", "scopeId"], ["--q", "q"], ["--offset", "offset"], ["--limit", "limit"]]);
    if (args.length % 2) throw invalid();
    for (let i = 0; i < args.length; i += 2) {
        const key = flags.get(args[i]);
        const value = args[i + 1];
        if (!key || Object.hasOwn(options, key) || value.startsWith("--")) throw invalid();
        if (key === "offset" || key === "limit") {
            if (!/^(0|[1-9][0-9]{0,5})$/.test(value)) throw invalid();
            options[key] = Number(value);
        } else options[key] = value;
    }
    return options;
}

module.exports = { registry, parseRegistryArgs };
