"use strict";

const { createHash } = require("node:crypto");
const { parseEnvelope } = require("./BackupFiles");
const { ContractError, validate } = require("./Contracts");
const { creatorReviews } = require("./CreatorReviews");
const { creatorIdentity } = require("./CreatorIdentity");
const { privateCreatorStore, conflict } = require("./CreatorDraftStore");
const { id: idSchema, version: versionSchema } = require("./DomainSchemas");

const codec = import("../../web/public/shared/portable-package.mjs");
const idPattern = new RegExp(idSchema.pattern);
const versionPattern = new RegExp(versionSchema.pattern);
const unavailable = () => new ContractError("OS_CREATOR_NOT_FOUND", "That private draft and version are unavailable.");
const invalid = () => new ContractError("OS_CREATOR_INVALID", "Choose a supported static package definition or backup. Nothing was restored.");
const sha256 = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const entry = ({ revision, payload: { definition: { id, version, type, name } } }) => ({ id, version, type, name, revision, state: "private-draft" });

function verifiedPayload(format, payload) {
    try { validate("manifest", format.toManifest(payload)); }
    catch (error) { if (error instanceof ContractError || error instanceof format.PackageFormatError) throw invalid(); throw error; }
}

function readManifest(format, bytes) {
    if (!Buffer.isBuffer(bytes) || bytes.length > format.MAX_PAYLOAD) throw invalid();
    try {
        const input = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
        const payload = format.fromManifest(validate("manifest", input));
        verifiedPayload(format, payload);
        return payload;
    } catch (error) {
        if (error instanceof SyntaxError || error instanceof ContractError || error instanceof format.PackageFormatError || error.code === "ERR_ENCODING_INVALID_ENCODED_DATA") throw invalid();
        throw error;
    }
}

function readArtifact(format, bytes) {
    let artifact;
    try { artifact = parseEnvelope(bytes, format.MAX_BUNDLE); }
    catch (error) { if (error.code === "OS_BACKUP_INVALID") throw invalid(); throw error; }
    verifiedPayload(format, artifact.payload);
    return artifact;
}

function preview(payload, checksum, binding, reviewId) {
    return { definition: payload.definition, sha256: checksum, reviewSha256: binding, reviewId, activation: "none", destination: "private-drafts",
        includes: "Only the displayed package definition. Text is copied verbatim, so review it for private material.",
        excludes: "No creator identity, credentials, grants, installed state, source connections, app data, or other packages." };
}

function artifactTarget(format, bytes, targetId) {
    if (!Buffer.isBuffer(bytes) || bytes.length > format.MAX_BUNDLE) throw invalid();
    const reviewedBytes = Buffer.from(bytes);
    const { payload, checksum } = readArtifact(format, reviewedBytes);
    const archiveSha256 = createHash("sha256").update(reviewedBytes).digest("hex");
    const sourcePackageId = payload.definition.id;
    if (targetId === undefined || targetId === sourcePackageId) return { payload, checksum, archiveSha256, sourcePackageId };
    if (typeof targetId !== "string" || targetId.length > idSchema.maxLength || !idPattern.test(targetId)) throw invalid();
    const target = { ...payload, definition: { ...payload.definition, id: targetId } };
    verifiedPayload(format, target);
    return { payload: target, checksum, archiveSha256, sourcePackageId };
}

// An opt-in server-side component, not a Console route, catalog installer,
// token issuer, or marketplace. Its adapter must own configuration and cap
// request bodies before buffering; clients never supply a store or issuer.
function creatorPortability({ directory, reviewClock, identity, ...issuerConfig }) {
    const { authenticate, checkOwner, realm } = creatorIdentity(identity, issuerConfig);
    const store = privateCreatorStore(directory);
    const prepared = creatorReviews(reviewClock);
    const review = (action, owner, checksum, subject) =>
        sha256(["agent-os-creator-review-v2", action, realm, store.binding, owner, checksum, subject]);
    function ownDraft(format, owner, id, version) {
        if (typeof id !== "string" || id.length > idSchema.maxLength || !idPattern.test(id) ||
            typeof version !== "string" || !versionPattern.test(version)) throw unavailable();
        const row = store.list(owner, payload => verifiedPayload(format, payload)).find(item => item.payload.definition.id === id);
        if (!row || row.payload.definition.version !== version) throw unavailable();
        return row;
    }
    function save(format, assertion, owner, payload) {
        return entry(store.add(owner, payload, item => verifiedPayload(format, item), () => checkOwner(assertion, owner)));
    }
    return Object.freeze({
        async list(assertion) {
            const format = await codec;
            const owner = authenticate(assertion);
            const drafts = store.list(owner, item => verifiedPayload(format, item));
            checkOwner(assertion, owner);
            return drafts.map(entry);
        },
        async createDraft(assertion, manifestBytes) {
            const format = await codec;
            const owner = authenticate(assertion);
            return save(format, assertion, owner, readManifest(format, manifestBytes));
        },
        async previewExport(assertion, id, version) {
            const format = await codec;
            const owner = authenticate(assertion);
            const { payload, revision } = ownDraft(format, owner, id, version);
            const checksum = sha256(payload);
            const binding = review("export", owner, checksum, revision);
            const reviewId = prepared.issue(owner, "export", binding);
            checkOwner(assertion, owner);
            return { ...preview(payload, checksum, binding, reviewId), destination: "backup-download" };
        },
        async exportBackup(assertion, id, version, reviewId) {
            const format = await codec;
            const owner = authenticate(assertion);
            const { payload, revision } = ownDraft(format, owner, id, version);
            const checksum = sha256(payload);
            prepared.take(reviewId, owner, "export", review("export", owner, checksum, revision));
            checkOwner(assertion, owner);
            return Buffer.from(JSON.stringify({ sha256: checksum, payload }) + "\n");
        },
        async previewRestore(assertion, artifactBytes, targetId) {
            const format = await codec;
            const owner = authenticate(assertion);
            const { payload, checksum, archiveSha256, sourcePackageId } = artifactTarget(format, artifactBytes, targetId);
            const occupied = store.list(owner, item => verifiedPayload(format, item)).some(row => row.payload.definition.id === payload.definition.id);
            if (occupied) {
                checkOwner(assertion, owner);
                throw conflict();
            }
            const binding = review("restore", owner, archiveSha256, [checksum, payload.definition.id]);
            const reviewId = prepared.issue(owner, "restore", binding);
            checkOwner(assertion, owner);
            return { ...preview(payload, checksum, binding, reviewId), sourcePackageId, archiveSha256 };
        },
        async restoreDraft(assertion, artifactBytes, reviewId, targetId) {
            const format = await codec;
            const owner = authenticate(assertion);
            const { payload, checksum, archiveSha256 } = artifactTarget(format, artifactBytes, targetId);
            prepared.take(reviewId, owner, "restore", review("restore", owner, archiveSha256, [checksum, payload.definition.id]));
            return save(format, assertion, owner, payload);
        }
    });
}

module.exports = { creatorPortability };
