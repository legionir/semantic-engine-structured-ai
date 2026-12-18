"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const AtomicFile = require("../persistence/AtomicFile");
const { checkedBytes, privateMode, publishBackup, readEnvelope } = require("./BackupFiles");
const { manifestKey, read } = require("./PlatformStore");
const { restoreInactiveStatic } = require("./Catalog");
const { staticRole } = require("./CapabilityManifests");
const { ContractError, validate } = require("./Contracts");
const { id: packageSchema, version: versionSchema } = require("./DomainSchemas");

const codec = import("../../web/public/shared/portable-package.mjs");
const packageId = new RegExp(packageSchema.pattern);
const packageVersion = new RegExp(versionSchema.pattern);
const bad = (code, message) => new ContractError(`OS_PORTABLE_${code}`, message);
const invalid = () => bad("INVALID", "Not a supported static package backup. No files were imported.");
const hash = data => createHash("sha256").update(JSON.stringify(data)).digest("hex");

function manifestFor(format, payload) {
    try { return validate("manifest", format.toManifest(payload)); }
    catch (error) { if (error instanceof ContractError || error instanceof format.PackageFormatError) throw invalid(); throw error; }
}

function selected(format, root, id, version) {
    if (typeof id !== "string" || id.length > packageSchema.maxLength || !packageId.test(id) ||
        typeof version !== "string" || !packageVersion.test(version)) {
        throw bad("SELECTION", "Supply one registered system package ID and its exact version.");
    }
    const { state } = catalogDirectory(root);
    const row = state.packages.find(({ active }) => active.scope.kind === "system" && active.id === id);
    const manifest = row?.active;
    if (!manifest || manifest.version !== version) throw bad("NOT_FOUND", "The selected system package version is no longer current or available.");
    if (!["text-card", "text-widget"].includes(staticRole(manifest))) {
        throw bad("UNSUPPORTED", "Only source-free text card apps and text widgets with no capability or dependency declarations are portable.");
    }
    let payload;
    try { payload = format.fromManifest(manifest); }
    catch (error) { if (error instanceof format.PackageFormatError) throw invalid(); throw error; }
    manifestFor(format, payload);
    return payload;
}

function verified(format, file, { staged = false } = {}) {
    if (typeof file !== "string" || (!staged && !file.endsWith(".agent-os-package.json"))) throw invalid();
    let envelope;
    try { envelope = readEnvelope(file, format.MAX_BUNDLE); }
    catch (error) { if (error.code === "OS_BACKUP_INVALID") throw invalid(); throw error; }
    const { payload, checksum, fileSha256 } = envelope;
    return { payload, checksum, fileSha256, manifest: manifestFor(format, payload) };
}

function preview(payload, checksum) {
    return { schemaVersion: 1, format: payload.format, sha256: checksum, definition: payload.definition,
        includes: "Only the displayed package definition. Text is copied verbatim, so review it for private material.",
        excludes: "No structured credential fields, grants, installed state, source connections, app data, or other packages. A package ID is retained; the widget’s source ID field is omitted.",
        activation: "none" };
}

function checkReview(expected, actual) {
    if (typeof expected !== "string" || !/^[a-f0-9]{64}$/.test(expected) || expected !== actual) {
        throw bad("REVIEW", "The reviewed checksum is missing or no longer matches. Read the current preview before trying again.");
    }
}

function trustedDirectory(directory) {
    const info = fs.lstatSync(directory, { bigint: true });
    if (!info.isDirectory() || (process.platform !== "win32" && (info.uid !== BigInt(process.getuid()) || (info.mode & 0o022n)))) {
        throw bad("DESTINATION", "Use an existing, trusted output folder that other users cannot write to.");
    }
    return info;
}

function checkDestination(target, ending) {
    if (typeof target !== "string" || !target.endsWith(ending) || path.basename(target) === ending) {
        throw bad("DESTINATION", `Choose a new output file ending in ${ending}.`);
    }
    const parent = path.dirname(target);
    trustedDirectory(parent);
    return parent;
}

function blockedOutput(error) {
    if (error.code === "EEXIST") throw bad("OCCUPIED", "The destination already exists. It was not replaced.");
    throw error;
}

async function previewExport(root, id, version) {
    const payload = selected(await codec, root, id, version);
    return preview(payload, hash(payload));
}

async function exportPackage(root, id, version, file, expected) {
    const format = await codec;
    const payload = selected(format, root, id, version);
    const digest = hash(payload);
    checkReview(expected, digest);
    checkDestination(file, ".agent-os-package.json");
    try { publishBackup(file, payload, format.MAX_PAYLOAD, staged => verified(format, staged, { staged: true })); }
    catch (error) { blockedOutput(error); }
    return { packageId: id, version, sha256: digest, exportedFile: file, activation: "none" };
}

async function inspectPackage(file) {
    const { payload, checksum, fileSha256 } = verified(await codec, file);
    return { ...preview(payload, checksum), fileSha256 };
}

async function restoreManifest(file, target, expected, expectedFileSha256) {
    const { manifest, checksum, fileSha256 } = verified(await codec, file);
    checkReview(expected, checksum);
    if (expectedFileSha256 !== undefined) checkReview(expectedFileSha256, fileSha256);
    const parent = checkDestination(target, ".agent-os-manifest.json");
    const staging = fs.mkdtempSync(path.join(parent, ".agent-os-portable-"));
    const staged = path.join(staging, "manifest.json");
    try {
        const bytes = Buffer.from(JSON.stringify(manifest, null, 2) + "\n");
        AtomicFile.writeFile(staged, bytes, privateMode);
        checkedBytes(staged, bytes);
        fs.linkSync(staged, target);
    } catch (error) { blockedOutput(error); }
    finally { fs.rmSync(staging, { recursive: true, force: true }); }
    return { packageId: manifest.id, version: manifest.version, sha256: checksum, restoredFile: target, activation: "not-registered" };
}

function catalogDirectory(directory, allowEmpty = false) {
    const info = trustedDirectory(directory);
    const actual = fs.realpathSync(directory);
    const catalog = fs.lstatSync(path.join(actual, "catalog.json"), { throwIfNoEntry: false });
    if (catalog ? !catalog.isFile() : !allowEmpty || fs.readdirSync(actual).length !== 0) {
        throw bad("DESTINATION", "Choose a usable Agent OS catalog or, for restore, an empty folder you own.");
    }
    return { actual, info, state: read(actual) };
}

function verifiedDestination(format, file, directory) {
    const artifact = verified(format, file);
    const { actual, info, state } = catalogDirectory(directory, true);
    if (state.packages.some(item => manifestKey(item.active) === manifestKey(artifact.manifest))) {
        throw bad("OCCUPIED", "This system package ID is already registered. Nothing was replaced.");
    }
    return { ...artifact, actual, reviewSha256: hash({ action: "restore-disabled-v2", destination: actual,
        device: String(info.dev), directoryIdentity: String(info.ino), directoryBirth: String(info.birthtimeNs),
        artifactSha256: artifact.checksum, artifactFileSha256: artifact.fileSha256 }) };
}

async function previewRestore(file, directory) {
    const { payload, checksum, fileSha256, actual, reviewSha256 } = verifiedDestination(await codec, file, directory);
    return { ...preview(payload, checksum), fileSha256, destination: actual, reviewSha256, restoreAs: "disabled" };
}

async function restoreDisabled(file, directory, expected) {
    const { manifest, checksum, actual, reviewSha256 } = verifiedDestination(await codec, file, directory);
    checkReview(expected, reviewSha256);
    const result = restoreInactiveStatic(actual, manifest, { actor: "local-operator", correlationId: randomUUID() });
    return { packageId: manifest.id, version: manifest.version, sha256: checksum, destination: actual, activation: result };
}

module.exports = { previewExport, exportPackage, inspectPackage, restoreManifest, previewRestore, restoreDisabled };
