"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { ContractError } = require("./Contracts");
const { creatorIdentity } = require("./CreatorIdentity");
const { creatorReviews } = require("./CreatorReviews");
const { creatorAssignmentSnapshot } = require("./CreatorAssignmentSnapshot");
const { activeLifecycleId, isLifecycleEvent } = require("./EventCatalog");
const { manifestKey, read } = require("./PlatformStore");
const { id, version, opaqueId } = require("./DomainSchemas");

const codec = import("../../web/public/shared/portable-package.mjs");
const digest = /^[a-f0-9]{64}$/;
const idPattern = new RegExp(id.pattern);
const versionPattern = new RegExp(version.pattern);
const eventPattern = new RegExp(opaqueId.pattern);
const valid = (value, pattern, limit) => typeof value === "string" && value.length <= limit && pattern.test(value) && !/[\r\n]/.test(value);
const validDigest = value => valid(value, digest, 64);
const validId = value => valid(value, idPattern, id.maxLength);
const validVersion = value => valid(value, versionPattern, 29);
const hash = data => createHash("sha256").update(JSON.stringify(data)).digest("hex");
const unavailable = () => new ContractError("OS_CREATOR_NOT_FOUND", "That installed static package and version are unavailable.");

// These are privileged deployment inputs, not a signature, a claim issued to
// the caller, or proof of entitlement. The catalog's parents must be trusted.
function privateCatalogStamp(directory) {
    if (process.platform !== "linux" || typeof directory !== "string" || !path.isAbsolute(directory) || path.resolve(directory) !== directory) {
        throw new TypeError("Use a dedicated private Linux catalog directory.");
    }
    const info = fs.lstatSync(directory, { bigint: true });
    if (fs.realpathSync(directory) !== directory || !info.isDirectory() || info.uid !== BigInt(process.getuid()) || (info.mode & 0o077n) !== 0n || info.birthtimeNs <= 0n) {
        throw new TypeError("The catalog directory identity or permissions could not be verified.");
    }
    return hash([directory, String(info.dev), String(info.ino), String(info.birthtimeNs)]);
}

function fixtureBindings(bindings, realm, stamp) {
    if (!Array.isArray(bindings) || bindings.length > 512) throw new TypeError("Use a bounded trusted assignment table.");
    const lookup = new Map();
    const fields = ["realm", "catalogStamp", "owner", "id", "version", "lifecycle", "manifestSha256"];
    for (const row of bindings) {
        if (!row || Object.keys(row).length !== fields.length || !fields.every(field => Object.hasOwn(row, field)) ||
            row.realm !== realm || row.catalogStamp !== stamp ||
            !validDigest(row.owner) || !validId(row.id) || !validVersion(row.version) ||
            !valid(row.lifecycle, eventPattern, 128) || !validDigest(row.manifestSha256) || lookup.has(row.id)) {
            throw new TypeError("Each assignment must bind one verified creator to one exact installed revision.");
        }
        lookup.set(row.id, Object.freeze({ owner: row.owner, version: row.version, lifecycle: row.lifecycle, manifestSha256: row.manifestSha256 }));
    }
    return lookup;
}

// Unmounted read-only fixture prerequisite. Only trusted composition may set
// these inputs; this module assigns no creator and has no claim or restore API.
function creatorInstalledBackup({ directory, bindings, assignment, reviewClock, identity, ...issuerConfig }) {
    const { authenticate, checkOwner, realm, assignmentKey } = creatorIdentity(identity, issuerConfig);
    const stamp = privateCatalogStamp(directory);
    if ((bindings === undefined) === (assignment === undefined)) throw new TypeError("Choose one trusted assignment source.");
    if (assignment !== undefined && assignmentKey === undefined) throw new TypeError("Signed assignment snapshots require the pinned-key creator boundary.");
    const checkBindings = rows => fixtureBindings(rows, realm, stamp);
    const fixed = bindings === undefined ? undefined : Object.freeze({ bindings: checkBindings(bindings), revision: "fixed-fixture" });
    const ownership = fixed ? () => fixed : creatorAssignmentSnapshot(assignment, {
        catalogDirectory: directory, creatorKey: assignmentKey, realm, catalogStamp: stamp, checkBindings
    });
    const reviews = creatorReviews(reviewClock);
    const action = "installed-backup";

    function catalog() {
        if (privateCatalogStamp(directory) !== stamp) throw unavailable();
        const stat = fs.lstatSync(path.join(directory, "catalog.json"));
        if (!stat.isFile() || stat.uid !== process.getuid() || stat.nlink !== 1 || (stat.mode & 0o077) !== 0) throw unavailable();
        const state = read(directory);
        if (privateCatalogStamp(directory) !== stamp) throw unavailable();
        return state;
    }

    function access(format, operation) {
        try { return operation(); }
        catch (error) {
            if (error instanceof ContractError || error instanceof TypeError || error instanceof format.PackageFormatError || error.syscall) throw unavailable();
            throw error;
        }
    }

    function assignedPayload(format, binding, row, last) {
        if (!row || row.enabled === false || row.active.version !== binding.version || row.serviceGrant !== undefined ||
            activeLifecycleId(last, binding.version) !== binding.lifecycle || hash(row.active) !== binding.manifestSha256) return null;
        try { return format.fromManifest(row.active); }
        catch (error) { if (error instanceof format.PackageFormatError) return null; throw error; }
    }

    function select(format, owner, packageId, packageVersion) {
        if (!validId(packageId) || !validVersion(packageVersion)) throw unavailable();
        return access(format, () => {
            const { bindings, revision } = ownership();
            const binding = bindings.get(packageId);
            if (!binding || binding.owner !== owner || binding.version !== packageVersion) throw unavailable();
            const state = catalog();
            const key = manifestKey({ scope: { kind: "system" }, id: packageId });
            const row = state.packages.find(({ active }) => manifestKey(active) === key);
            const last = state.events.findLast(event => isLifecycleEvent(event) && manifestKey({ id: event.payload.packageId, scope: event.scope }) === key);
            const payload = assignedPayload(format, binding, row, last);
            if (!payload) throw unavailable();
            const checksum = hash(payload);
            return { payload, checksum, revision, review: hash([action, realm, stamp, owner, packageId, packageVersion, binding.lifecycle, binding.manifestSha256, checksum, revision]) };
        });
    }

    function inventory(format, owner) {
        return access(format, () => {
            const { bindings, revision } = ownership();
            const eligible = new Map([...bindings].filter(([, binding]) => binding.owner === owner));
            if (!eligible.size) return { items: [], revision };
            const state = catalog();
            const lifecycle = new Map();
            for (const event of state.events) {
                const packageId = event.payload.packageId;
                if (event.scope.kind === "system" && eligible.has(packageId) && isLifecycleEvent(event)) lifecycle.set(packageId, event);
            }
            const items = [];
            for (const row of state.packages) {
                const packageId = row.active.id;
                const binding = eligible.get(packageId);
                if (!binding || row.active.scope.kind !== "system") continue;
                const view = assignedPayload(format, binding, row, lifecycle.get(packageId));
                if (view) {
                    const { id, version, name, type } = view.definition;
                    items.push({ id, version, name, type });
                }
            }
            items.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
            return { items, revision };
        });
    }

    function checkAssignments(revision) {
        try { if (ownership().revision !== revision) throw unavailable(); }
        catch (error) { if (error instanceof ContractError) throw unavailable(); throw error; }
    }

    return Object.freeze({
        async list(assertion) {
            const format = await codec;
            const owner = authenticate(assertion);
            const { items, revision } = inventory(format, owner);
            checkAssignments(revision);
            checkOwner(assertion, owner);
            return items;
        },
        async previewExport(assertion, packageId, packageVersion) {
            const format = await codec;
            const owner = authenticate(assertion);
            const { payload, checksum, review, revision } = select(format, owner, packageId, packageVersion);
            const reviewId = reviews.issue(owner, action, review);
            checkAssignments(revision);
            checkOwner(assertion, owner);
            return { definition: payload.definition, sha256: checksum, reviewId,
                includes: "Only the displayed definition. Text is copied verbatim, so review it for private material.",
                activation: "none", destination: "backup-download" };
        },
        async exportBackup(assertion, packageId, packageVersion, reviewId) {
            const format = await codec;
            const owner = authenticate(assertion);
            const { payload, checksum, review, revision } = select(format, owner, packageId, packageVersion);
            reviews.take(reviewId, owner, action, review);
            checkAssignments(revision);
            checkOwner(assertion, owner);
            return Buffer.from(JSON.stringify({ sha256: checksum, payload }) + "\n");
        }
    });
}

module.exports = { creatorInstalledBackup, privateCatalogStamp };
