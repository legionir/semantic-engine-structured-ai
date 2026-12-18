"use strict";

const { createHash } = require("node:crypto");
const { parseEnvelope } = require("./BackupFiles");
const { ContractError, validate } = require("./Contracts");
const { trustedCreatorIssuer } = require("./CreatorIdentity");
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

function preview(payload, checksum, reviewSha256) {
    return { definition: payload.definition, sha256: checksum, reviewSha256, activation: "none", destination: "private-drafts",
        includes: "Only the displayed package definition. Text is copied verbatim, so review it for private material.",
        excludes: "No creator identity, credentials, grants, installed state, source connections, app data, or other packages." };
}

function expectReview(expected, actual) {
    if (expected !== actual) throw new ContractError("OS_CREATOR_REVIEW", "The reviewed selection or destination no longer matches. Preview it again.");
}

// An opt-in server-side component, not a Console route, catalog installer,
// token issuer, or marketplace. Its adapter must own configuration and cap
// request bodies before buffering; clients never supply a store or issuer.
function creatorPortability({ directory, ...issuerConfig }) {
    const { authenticate, realm } = trustedCreatorIssuer(issuerConfig);
    const store = privateCreatorStore(directory);
    const review = (action, owner, checksum, revision) =>
        sha256(["agent-os-creator-review-v1", action, realm, store.binding, owner, checksum, revision ?? null]);
    function ownDraft(format, owner, id, version) {
        if (typeof id !== "string" || id.length > idSchema.maxLength || !idPattern.test(id) ||
            typeof version !== "string" || !versionPattern.test(version)) throw unavailable();
        const row = store.list(owner, payload => verifiedPayload(format, payload)).find(item => item.payload.definition.id === id);
        if (!row || row.payload.definition.version !== version) throw unavailable();
        return row;
    }
    function save(format, assertion, owner, payload) {
        return entry(store.add(owner, payload, item => verifiedPayload(format, item), () => authenticate(assertion)));
    }
    return Object.freeze({
        async list(assertion) {
            const format = await codec;
            const owner = authenticate(assertion);
            const drafts = store.list(owner, item => verifiedPayload(format, item));
            authenticate(assertion);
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
            authenticate(assertion);
            return { ...preview(payload, checksum, review("export", owner, checksum, revision)), destination: "backup-download" };
        },
        async exportBackup(assertion, id, version, expected) {
            const format = await codec;
            const owner = authenticate(assertion);
            const { payload, revision } = ownDraft(format, owner, id, version);
            const checksum = sha256(payload);
            authenticate(assertion);
            expectReview(expected, review("export", owner, checksum, revision));
            return Buffer.from(JSON.stringify({ sha256: checksum, payload }) + "\n");
        },
        async previewRestore(assertion, artifactBytes) {
            const format = await codec;
            const owner = authenticate(assertion);
            const { payload, checksum } = readArtifact(format, artifactBytes);
            const occupied = store.list(owner, item => verifiedPayload(format, item)).some(row => row.payload.definition.id === payload.definition.id);
            authenticate(assertion);
            if (occupied) throw conflict();
            return preview(payload, checksum, review("restore", owner, checksum));
        },
        async restoreDraft(assertion, artifactBytes, expected) {
            const format = await codec;
            const owner = authenticate(assertion);
            const { payload, checksum } = readArtifact(format, artifactBytes);
            expectReview(expected, review("restore", owner, checksum));
            return save(format, assertion, owner, payload);
        }
    });
}

module.exports = { creatorPortability };
