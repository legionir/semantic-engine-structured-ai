"use strict";

const fs = require("node:fs");
const { isDeepStrictEqual } = require("util");
const { ContractError, validate, packageEvent } = require("./Contracts");
const { installedIdentity, manifestKey, read, transaction } = require("./PlatformStore");
const { digest, isProducer, isConsumer, makeGrant, staticRole } = require("./CapabilityManifests");
const { checkCapability, result } = require("./CapabilityService");
const { SERVICE_READ } = require("./CapabilityCatalog");
const { opaqueId } = require("./DomainSchemas");
const { activeLifecycleId, isLifecycleEvent, removalName } = require("./EventCatalog");
const validEventId = new RegExp(opaqueId.pattern);
const reviewPattern = /^[a-f0-9]{64}(?![\s\S])/;

function compare(a, b) {
    const aa = a.split(".").map(Number);
    const bb = b.split(".").map(Number);
    return aa[0] - bb[0] || aa[1] - bb[1] || aa[2] - bb[2];
}

// Registry only. This is not an installer for executable content.
function register(root, input, meta, { expectedLifecycle } = {}) {
    const manifest = structuredClone(validate("manifest", input));
    validateExpectedLifecycle(expectedLifecycle);
    const key = manifestKey(manifest);
    return transaction(root, state => {
        const row = state.packages.find(item => manifestKey(item.active) === key);
        if (expectedLifecycle !== undefined) checkUpdate(state, key, row, manifest, expectedLifecycle);
        if (row && isDeepStrictEqual(row.active, manifest)) return "unchanged";
        if (row && (row.active.type !== manifest.type || compare(manifest.version, row.active.version) <= 0)) {
            throw new ContractError("OS_PACKAGE_CONFLICT", "A change needs a newer version of the same package type.");
        }
        if (row) {
            const role = staticRole(row.active);
            if (role && staticRole(manifest) !== role) {
                throw new ContractError("OS_PACKAGE_INCOMPATIBLE", "A static package update must keep its current renderer contract.");
            }
            clearServiceGrants(state, row);
            row.previous = row.active;
            row.active = manifest;
        } else {
            state.packages.push({ active: manifest, previous: null, enabled: true });
        }
        state.events.push(packageEvent(row ? "updated" : "registered", manifest, meta));
        return row ? "updated" : "registered";
    });
}

// Restore a reviewed static artifact as a new, disabled registry row. This
// path cannot update even an identical catalog entry, or copy old grants.
function restoreInactiveStatic(root, input, meta) {
    const manifest = structuredClone(validate("manifest", input));
    if (!["text-card", "text-widget"].includes(staticRole(manifest))) {
        throw new ContractError("OS_PACKAGE_INCOMPATIBLE", "Only source-free static apps and widgets can be restored this way.");
    }
    return transaction(root, state => {
        if (state.packages.some(item => manifestKey(item.active) === manifestKey(manifest))) {
            throw new ContractError("OS_PACKAGE_CONFLICT", "This package ID is already registered. The existing entry was not changed.");
        }
        state.packages.push({ active: manifest, previous: null, enabled: false });
        state.events.push(packageEvent("registered", manifest, meta));
        return "restored-disabled";
    });
}

function rollbackConflict() {
    return new ContractError("OS_PACKAGE_CONFLICT", "The exact current manifest or its rollback target is unavailable. Inspect the catalog before retrying.");
}

function rollbackDirectory(root) {
    let directory, info;
    try {
        directory = fs.realpathSync(root);
        info = fs.lstatSync(directory, { bigint: true });
    } catch (error) {
        if (error.code === "ENOENT" || error.code === "ENOTDIR") throw rollbackConflict();
        throw error;
    }
    if (!info.isDirectory()) throw rollbackConflict();
    return { directory, device: String(info.dev), inode: String(info.ino), birth: String(info.birthtimeNs) };
}

function reviewRollbackAt(state, manifest, destination) {
    const key = manifestKey(manifest);
    const row = state.packages.find(item => manifestKey(item.active) === key);
    const lifecycleEventId = activeLifecycleId(latestLifecycle(state, key).latest, manifest.version);
    if (!lifecycleEventId || !row?.previous || !isDeepStrictEqual(row.active, manifest)) throw rollbackConflict();
    const role = staticRole(row.active);
    if (!role || staticRole(row.previous) !== role) {
        throw new ContractError("OS_PACKAGE_INCOMPATIBLE", "A reviewed rollback needs an earlier static manifest with the same renderer contract.");
    }
    const previous = { version: row.previous.version, name: row.previous.name, renderer: role, definitionSha256: digest(row.previous) };
    const status = row.enabled === false ? "disabled" : "installed";
    const preview = { schemaVersion: 1, packageId: manifest.id, scope: manifest.scope, version: manifest.version, status, lifecycleEventId, previous };
    return { ...preview, reviewSha256: digest({ action: "static-rollback-v1", destination, preview, activeSha256: digest(row.active) }) };
}

function previewRollback(root, input) {
    const manifest = structuredClone(validate("manifest", input));
    const destination = rollbackDirectory(root);
    return reviewRollbackAt(read(destination.directory), manifest, destination);
}

function rollback(root, input, meta, { expectedLifecycle, expectedReview } = {}) {
    const manifest = structuredClone(validate("manifest", input));
    validateExpectedLifecycle(expectedLifecycle);
    const reviewed = expectedReview !== undefined;
    if (reviewed && (expectedLifecycle !== undefined || typeof expectedReview !== "string" || !reviewPattern.test(expectedReview))) {
        throw new ContractError("OS_PACKAGE_REVISION_INVALID", "Use one checksum from the exact current rollback preview.");
    }
    const key = manifestKey(manifest);
    const directory = reviewed ? rollbackDirectory(root).directory : root;
    return transaction(directory, state => {
        const row = state.packages.find(item => manifestKey(item.active) === key);
        if (reviewed && reviewRollbackAt(state, manifest, rollbackDirectory(directory)).reviewSha256 !== expectedReview) throw rollbackConflict();
        if (expectedLifecycle !== undefined && activeLifecycleId(latestLifecycle(state, key).latest, manifest.version) !== expectedLifecycle) {
            throw new ContractError("OS_PACKAGE_CONFLICT", "The exact catalog lifecycle changed or cannot be verified. Recheck the current and prior versions before rollback.");
        }
        if (!row || !isDeepStrictEqual(row.active, manifest) || row.previous === null) {
            throw new ContractError("OS_PACKAGE_CONFLICT", "The exact current manifest or its rollback target is unavailable.");
        }
        clearServiceGrants(state, row);
        row.active = row.previous;
        row.previous = null;
        state.events.push(packageEvent("rolled-back", row.active, meta));
        return row.active;
    });
}

function latestLifecycle(state, key) {
    let latest, before;
    for (let i = state.events.length - 1; i >= 0; i--) {
        const event = state.events[i];
        if (!isLifecycleEvent(event) || manifestKey({ id: event.payload.packageId, scope: event.scope }) !== key) continue;
        if (latest) { before = event; break; }
        latest = event;
    }
    return { latest, before };
}

function validateExpectedLifecycle(expectedLifecycle) {
    if (expectedLifecycle !== undefined && (typeof expectedLifecycle !== "string" || !validEventId.test(expectedLifecycle) || /[\r\n]/.test(expectedLifecycle))) {
        throw new ContractError("OS_PACKAGE_REVISION_INVALID", "Use the lifecycle event ID from the exact catalog entry.");
    }
}

function checkUpdate(state, key, row, next, expected) {
    if (row) {
        const { latest, before } = latestLifecycle(state, key);
        const matching = activeLifecycleId(latest, row.active.version);
        if (matching === expected) return;
        // There is still enough durable evidence to recognize the exact
        // update only while its written manifest and direct predecessor survive.
        if (matching && latest.name === "os.package.updated.v1" && row.previous &&
            activeLifecycleId(before, row.previous.version) === expected && isDeepStrictEqual(row.active, next)) return;
    }
    throw new ContractError("OS_PACKAGE_CONFLICT", "The exact catalog lifecycle changed or cannot be verified. Recheck the installed version before updating it.");
}

// Reconcile a lost removal result only against the exact installation's
// audited history. An identical manifest can be installed again later.
function checkRemoval(state, key, active, manifest, expected) {
    const { latest, before } = latestLifecycle(state, key);
    if (active) {
        if (activeLifecycleId(latest, active.version) === expected && isDeepStrictEqual(active, manifest)) return;
    } else if (latest?.name === removalName && latest.payload.version === manifest.version && activeLifecycleId(before, manifest.version) === expected) {
        return;
    }
    throw new ContractError("OS_PACKAGE_CONFLICT", "The exact catalog lifecycle changed or cannot be verified. Recheck the installation before removing it.");
}

function remove(root, input, meta, { expectedLifecycle } = {}) {
    const manifest = validate("manifest", input);
    validateExpectedLifecycle(expectedLifecycle);
    const key = manifestKey(manifest);
    return transaction(root, state => {
        const index = state.packages.findIndex(item => manifestKey(item.active) === key);
        if (expectedLifecycle !== undefined) checkRemoval(state, key, state.packages[index]?.active, manifest, expectedLifecycle);
        if (index < 0) return false;
        if (state.packages[index].active.version !== manifest.version) throw new ContractError("OS_PACKAGE_CONFLICT", "The expected version changed.");
        const [row] = state.packages.splice(index, 1);
        clearServiceGrants(state, row);
        state.events.push(packageEvent("removed", row.active, meta));
        return true;
    });
}

function checkStateChange(state, key, row, manifest, enabled, expected) {
    const { latest, before } = latestLifecycle(state, key);
    const matching = activeLifecycleId(latest, manifest.version);
    if (isDeepStrictEqual(row.active, manifest)) {
        if (matching === expected) return;
        const action = enabled ? "os.package.enabled.v1" : "os.package.disabled.v1";
        // The requested transition immediately followed the reviewed event.
        // A later reversal or reinstall must not be mistaken for this retry.
        if (matching && latest.name === action && (row.enabled !== false) === enabled && activeLifecycleId(before, manifest.version) === expected) return;
    }
    throw new ContractError("OS_PACKAGE_CONFLICT", "The exact catalog lifecycle changed or cannot be verified. Recheck the installation before changing its state.");
}

function setEnabled(root, input, enabled, meta, { expectedLifecycle } = {}) {
    const manifest = validate("manifest", input);
    if (typeof enabled !== "boolean") throw new ContractError("OS_PACKAGE_STATE_INVALID", "The requested package state is invalid.");
    validateExpectedLifecycle(expectedLifecycle);
    const key = manifestKey(manifest);
    return transaction(root, state => {
        const row = state.packages.find(item => manifestKey(item.active) === key);
        if (!row || row.active.version !== manifest.version) throw new ContractError("OS_PACKAGE_CONFLICT", "The expected installed version is unavailable.");
        if (expectedLifecycle !== undefined) checkStateChange(state, key, row, manifest, enabled, expectedLifecycle);
        if ((row.enabled !== false) === enabled) return "unchanged";
        if (!enabled) clearServiceGrants(state, row);
        row.enabled = enabled;
        state.events.push(packageEvent(enabled ? "enabled" : "disabled", row.active, meta));
        return enabled ? "enabled" : "disabled";
    });
}

function clearServiceGrants(state, row) {
    if (row.serviceGrant) delete row.serviceGrant;
    if (isProducer(row.active)) {
        for (const candidate of state.packages) {
            if (candidate.serviceGrant?.serviceId === row.active.id) delete candidate.serviceGrant;
        }
    }
}

function installedService(state, serviceId) {
    return state.packages.find(candidate => candidate.active.id === serviceId && isProducer(candidate.active));
}

// Explicit local operator check. It writes only a bounded decision record,
// never a grant, package change or service result. HTTP views use the same
// policy on their read-only snapshots but do not append on each browse.
function checkService(root, input, meta) {
    const manifest = structuredClone(validate("manifest", input));
    return transaction(root, state => {
        const row = state.packages.find(item => manifestKey(item.active) === manifestKey(manifest));
        if (!row) throw new ContractError("OS_SERVICE_CONSUMER", "No installed manifest at that scope and identity.");
        const check = isDeepStrictEqual(row.active, manifest)
            ? checkCapability(SERVICE_READ, row, installedService(state, row.active.view?.serviceId))
            : result("deny", "manifest-mismatch");
        state.events.push(packageEvent("service-checked", row.active, { ...meta, check }));
        return check;
    });
}

function serviceAccess(root, input, approve, meta) {
    const manifest = validate("manifest", input);
    if (typeof approve !== "boolean") throw new ContractError("OS_SERVICE_CONSUMER", "An explicit approval decision is required.");
    return transaction(root, state => {
        const row = state.packages.find(item => manifestKey(item.active) === manifestKey(manifest));
        const requester = installedIdentity(row);
        if (!requester || !isDeepStrictEqual(row.active, manifest) || !isConsumer(row.active)) {
            throw new ContractError("OS_SERVICE_CONSUMER", "Use the exact installed system service-card manifest.");
        }
        const serviceId = row.active.view.serviceId;
        if (!approve) {
            if (!row.serviceGrant) return "unchanged";
            delete row.serviceGrant;
            state.events.push(packageEvent("service-revoked", row.active, { ...meta, serviceId }));
            return "revoked";
        }
        const producer = installedService(state, serviceId);
        const target = installedIdentity(producer);
        const grant = target?.snapshot === requester.snapshot && producer.enabled !== false ? makeGrant(row.active, producer.active) : null;
        if (!grant || row.enabled === false) throw new ContractError("OS_SERVICE_UNAVAILABLE", "Enable both installed packages before granting access.");
        if (isDeepStrictEqual(row.serviceGrant, grant)) return "unchanged";
        row.serviceGrant = grant;
        state.events.push(packageEvent("service-granted", row.active, { ...meta, serviceId }));
        return "granted";
    });
}

function status(root) {
    return read(root).packages.map(({ active, previous, enabled, serviceGrant }) => ({ id: active.id, scope: active.scope, version: active.version,
        type: active.type, previousVersion: previous?.version ?? null, serviceGrant: serviceGrant?.serviceId ?? null, status: enabled === false ? "disabled" : "installed" }));
}

function list(root) {
    return read(root).packages.map(row => row.active);
}

module.exports = { restoreInactiveStatic, register, remove, rollback, previewRollback, serviceAccess, checkService, setEnabled, status, list };
