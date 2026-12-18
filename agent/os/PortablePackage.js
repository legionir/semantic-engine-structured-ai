"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const AtomicFile = require("../persistence/AtomicFile");
const { checkedBytes, privateMode, publishBackup, readEnvelope } = require("./BackupFiles");
const { manifestKey, read } = require("./PlatformStore");
const { restoreInactiveStatic } = require("./Catalog");
const { staticRole } = require("./CapabilityService");
const { ContractError, validate } = require("./Contracts");
const { id: packageSchema, version: versionSchema } = require("./DomainSchemas");

const FORMAT = "agent-os-static-package";
const MAX_PAYLOAD = 32 * 1024;
const MAX_BUNDLE = MAX_PAYLOAD + 256;
const packageId = new RegExp(packageSchema.pattern);
const packageVersion = new RegExp(versionSchema.pattern);
const keys = (value, allowed) => value && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).length === allowed.length && allowed.every(key => Object.hasOwn(value, key));
const bad = (code, message) => new ContractError(`OS_PORTABLE_${code}`, message);
const invalid = () => bad("INVALID", "Not a supported static package backup. No files were imported.");
const hash = data => createHash("sha256").update(JSON.stringify(data)).digest("hex");
const kinds = { application: "text-card", widget: "text-widget" };

function manifestFor(payload) {
    if (!keys(payload, ["schemaVersion", "format", "definition"]) || payload.schemaVersion !== 1 || payload.format !== FORMAT) throw invalid();
    const value = payload.definition;
    if (!value || typeof value.type !== "string" || !Object.hasOwn(kinds, value.type)) throw invalid();
    const widget = value.type === "widget";
    const fields = ["id", "name", "version", "type", "body", "maxViewBytes"];
    if (widget) fields.push("section", "order");
    if (!keys(value, fields) || (widget && !Number.isSafeInteger(value.order))) throw invalid();
    const kind = kinds[value.type];
    const view = { kind, body: value.body };
    // `sourceId` exists only to fit the existing renderer schema. It is not
    // a source connection, local widget ID or mapping to the original store.
    if (widget) Object.assign(view, { section: value.section, order: value.order, sourceId: "portable" });
    const manifest = { schemaVersion: 1, id: value.id, name: value.name, version: value.version, type: value.type,
        scope: { kind: "system" }, sdkVersion: 1, runtime: { kind: "declarative", entry: kind },
        capabilities: [], dependencies: [], lifecycle: { mode: "operator-managed", autoStart: false }, view };
    if (value.maxViewBytes !== null) manifest.resources = { maxViewBytes: value.maxViewBytes };
    try { return validate("manifest", manifest); }
    catch (error) { if (error instanceof ContractError) throw invalid(); throw error; }
}

function selected(root, id, version) {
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
    const definition = { id, name: manifest.name, version, type: manifest.type, body: manifest.view.body,
        maxViewBytes: manifest.resources?.maxViewBytes ?? null };
    if (manifest.type === "widget") Object.assign(definition, { section: manifest.view.section, order: manifest.view.order });
    const payload = { schemaVersion: 1, format: FORMAT, definition };
    manifestFor(payload);
    return payload;
}

function verified(file, { staged = false } = {}) {
    if (typeof file !== "string" || (!staged && !file.endsWith(".agent-os-package.json"))) throw invalid();
    let envelope;
    try { envelope = readEnvelope(file, MAX_BUNDLE); }
    catch (error) { if (error.code === "OS_BACKUP_INVALID") throw invalid(); throw error; }
    const { payload, checksum } = envelope;
    if (Buffer.byteLength(JSON.stringify(payload)) > MAX_PAYLOAD) throw invalid();
    return { payload, checksum, manifest: manifestFor(payload) };
}

function preview(payload, checksum) {
    return { schemaVersion: 1, format: FORMAT, sha256: checksum, definition: payload.definition,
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

function previewExport(root, id, version) {
    const payload = selected(root, id, version);
    return preview(payload, hash(payload));
}

function exportPackage(root, id, version, file, expected) {
    const payload = selected(root, id, version);
    const digest = hash(payload);
    checkReview(expected, digest);
    checkDestination(file, ".agent-os-package.json");
    try { publishBackup(file, payload, MAX_PAYLOAD, staged => verified(staged, { staged: true })); }
    catch (error) { blockedOutput(error); }
    return { packageId: id, version, sha256: digest, exportedFile: file, activation: "none" };
}

function inspectPackage(file) {
    const { payload, checksum } = verified(file);
    return preview(payload, checksum);
}

function restoreManifest(file, target, expected) {
    const { manifest, checksum } = verified(file);
    checkReview(expected, checksum);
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

function verifiedDestination(file, directory) {
    const artifact = verified(file);
    const { actual, info, state } = catalogDirectory(directory, true);
    if (state.packages.some(item => manifestKey(item.active) === manifestKey(artifact.manifest))) {
        throw bad("OCCUPIED", "This system package ID is already registered. Nothing was replaced.");
    }
    return { ...artifact, actual, reviewSha256: hash({ action: "restore-disabled", destination: actual,
        device: String(info.dev), directoryIdentity: String(info.ino), artifactSha256: artifact.checksum }) };
}

function previewRestore(file, directory) {
    const { payload, checksum, actual, reviewSha256 } = verifiedDestination(file, directory);
    return { ...preview(payload, checksum), destination: actual, reviewSha256, restoreAs: "disabled" };
}

function restoreDisabled(file, directory, expected) {
    const { manifest, checksum, actual, reviewSha256 } = verifiedDestination(file, directory);
    checkReview(expected, reviewSha256);
    const result = restoreInactiveStatic(actual, manifest, { actor: "local-operator", correlationId: randomUUID() });
    return { packageId: manifest.id, version: manifest.version, sha256: checksum, destination: actual, activation: result };
}

module.exports = { previewExport, exportPackage, inspectPackage, restoreManifest, previewRestore, restoreDisabled };
