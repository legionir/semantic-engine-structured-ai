"use strict";

const { isDeepStrictEqual } = require("util");
const { ContractError, validate, packageEvent } = require("./Contracts");
const { manifestKey, read, transaction } = require("./PlatformStore");

function compare(a, b) {
    const aa = a.split(".").map(Number);
    const bb = b.split(".").map(Number);
    return aa[0] - bb[0] || aa[1] - bb[1] || aa[2] - bb[2];
}

// Registry only. This is not an installer for executable content.
function register(root, input, meta) {
    const manifest = structuredClone(validate("manifest", input));
    return transaction(root, state => {
        const row = state.packages.find(item => manifestKey(item.active) === manifestKey(manifest));
        if (row && isDeepStrictEqual(row.active, manifest)) return "unchanged";
        if (row && (row.active.type !== manifest.type || compare(manifest.version, row.active.version) <= 0)) {
            throw new ContractError("OS_PACKAGE_CONFLICT", "A change needs a newer version of the same package type.");
        }
        if (row) {
            row.previous = row.active;
            row.active = manifest;
        } else {
            state.packages.push({ active: manifest, previous: null, enabled: true });
        }
        state.events.push(packageEvent(row ? "updated" : "registered", manifest, meta));
        return row ? "updated" : "registered";
    });
}

function rollback(root, input, meta) {
    const manifest = validate("manifest", input);
    return transaction(root, state => {
        const row = state.packages.find(item => manifestKey(item.active) === manifestKey(manifest));
        if (!row || row.active.version !== manifest.version || row.previous === null) {
            throw new ContractError("OS_PACKAGE_CONFLICT", "The expected version or its rollback target is unavailable.");
        }
        row.active = row.previous;
        row.previous = null;
        state.events.push(packageEvent("rolled-back", row.active, meta));
        return row.active;
    });
}

function remove(root, input, meta) {
    const manifest = validate("manifest", input);
    return transaction(root, state => {
        const index = state.packages.findIndex(item => manifestKey(item.active) === manifestKey(manifest));
        if (index < 0) return false;
        if (state.packages[index].active.version !== manifest.version) throw new ContractError("OS_PACKAGE_CONFLICT", "The expected version changed.");
        const [row] = state.packages.splice(index, 1);
        state.events.push(packageEvent("removed", row.active, meta));
        return true;
    });
}

function setEnabled(root, input, enabled, meta) {
    const manifest = validate("manifest", input);
    if (typeof enabled !== "boolean") throw new ContractError("OS_PACKAGE_STATE_INVALID", "The requested package state is invalid.");
    return transaction(root, state => {
        const row = state.packages.find(item => manifestKey(item.active) === manifestKey(manifest));
        if (!row || row.active.version !== manifest.version) throw new ContractError("OS_PACKAGE_CONFLICT", "The expected installed version is unavailable.");
        if ((row.enabled !== false) === enabled) return "unchanged";
        row.enabled = enabled;
        state.events.push(packageEvent(enabled ? "enabled" : "disabled", row.active, meta));
        return enabled ? "enabled" : "disabled";
    });
}

function status(root) {
    return read(root).packages.map(({ active, previous, enabled }) => ({ id: active.id, scope: active.scope, version: active.version,
        type: active.type, previousVersion: previous?.version ?? null, status: enabled === false ? "disabled" : "installed" }));
}

function list(root) {
    return read(root).packages.map(row => row.active);
}

module.exports = { register, remove, rollback, setEnabled, status, list };
