"use strict";

const fs = require("node:fs");
const path = require("node:path");
const RunLock = require("../persistence/RunLock");
const AtomicFile = require("../persistence/AtomicFile");
const { ContractError } = require("./Contracts");
const desktop = require("./OwnerDesktop");
const notes = require("./Notes");
const { checkedBytes, privateMode, publishCheckedBytes } = require("./BackupFiles");
const { sealedBackupCodec } = require("./SealedBackupCodec");

const format = "agent-os-owner-preview-state";
const codec = sealedBackupCodec({ magic: "AgentOS Owner Preview State\0v1\0", context: "agent-os:owner-preview-state:aes-256-gcm:v1",
    suffix: ".agent-os-owner-state.aosenc", maxPlaintext: desktop.MAX_BYTES + notes.MAX_FILE_BYTES + 512, codePrefix: "OS_OWNER_STATE",
    failureMessage: "Could not authenticate this encrypted owner preview backup. Check the file and key. Nothing was restored.",
    platformMessage: "Encrypted owner preview backup is currently supported only in the local Linux operator preview." });
const bad = (code, text) => new ContractError(`OS_OWNER_STATE_${code}`, text);
const invalid = () => bad("INVALID", "The owner preview backup did not contain exactly the supported layout and Notes records.");
const keys = (object, names) => object && !Array.isArray(object) && Object.keys(object).length === names.length && names.every(name => Object.hasOwn(object, name));

function checked(payload) {
    if (!keys(payload, ["format", "bundleVersion", "desktop", "notes"]) || payload.format !== format || payload.bundleVersion !== 1 ||
        !keys(payload.notes, ["schemaVersion", "revision", "updatedAt", "text"])) throw invalid();
    try {
        const layout = desktop.checked(payload.desktop);
        const note = notes.checked(payload.notes);
        if (layout.restoreOnSignIn || !note.revision) throw invalid();
        if (Buffer.byteLength(JSON.stringify(layout)) + 1 > desktop.MAX_BYTES ||
            Buffer.byteLength(JSON.stringify(note)) + 1 > notes.MAX_FILE_BYTES) throw invalid();
        const contents = { desktopVersion: layout.schemaVersion, desktopRevision: layout.revision,
            notesVersion: note.schemaVersion, notesRevision: note.revision, restoreOnSignIn: false };
        return { layout, note, contents };
    } catch (error) { if (error instanceof ContractError) throw invalid(); throw error; }
}

function snapshot(file, key) {
    const { payload, checksum } = codec.openSealed(file, key);
    const { layout, note, contents } = checked(payload);
    return { layout, note, summary: { format, bundleVersion: 1, checksum, contents } };
}

function regularFile(file) {
    const details = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!details || !details.isFile() || details.uid !== process.getuid() || (details.mode & 0o077) || details.nlink !== 1) {
        throw bad("SOURCE", "Both saved owner records must be private ordinary files. Nothing was backed up.");
    }
}

function exportState(dataHome, catalog, file, key) {
    codec.fileName(file);
    codec.privateDirectory(dataHome);
    const owner = desktop.atDataHome(dataHome);
    codec.privateDirectory(owner);
    codec.privateDirectory(catalog);
    codec.privateDirectory(path.dirname(file));
    if (catalog === owner) throw bad("SOURCE", "Choose separate existing owner and Notes directories.");
    const roots = [owner, catalog].sort();
    const release = RunLock.acquireRoots(roots, { owner: "agent-os-owner-preview-backup" });
    let bytes;
    try {
        for (const root of [owner, catalog]) codec.privateDirectory(root);
        regularFile(path.join(owner, "desktop.json"));
        regularFile(path.join(catalog, "notes.json"));
        const payload = { format, bundleVersion: 1, desktop: { ...desktop.read(owner), restoreOnSignIn: false }, notes: notes.read(catalog) };
        checked(payload);
        bytes = codec.seal(payload, key);
    } finally { release(); }
    let summary;
    try { publishCheckedBytes(file, bytes, staged => { summary = snapshot(staged, key).summary; }); }
    catch (error) {
        if (error.code === "EEXIST") throw bad("EXISTS", "The requested backup already exists and was not replaced.");
        throw error;
    }
    return summary;
}

function verifyState(file, key) {
    codec.fileName(file);
    return snapshot(file, key).summary;
}

function restoreState(parent, file, expected, key) {
    codec.fileName(file);
    codec.privateDirectory(parent);
    const { layout, note, summary } = snapshot(file, key);
    if (expected !== summary.checksum) throw bad("REVIEW", "Use the checksum from the verified encrypted backup. Nothing was restored.");
    const reservation = fs.mkdtempSync(path.join(parent, "agent-os-owner-state-"));
    const staged = path.join(reservation, ".staged");
    const dataHome = path.join(reservation, "restored");
    const desktopBytes = Buffer.from(JSON.stringify(layout) + "\n");
    const notesBytes = Buffer.from(JSON.stringify(note) + "\n");
    try {
        fs.mkdirSync(staged, { mode: 0o700 });
        const stagedCatalog = path.join(staged, "catalog");
        const stagedOwner = desktop.atDataHome(staged);
        fs.mkdirSync(stagedCatalog, { mode: 0o700 });
        fs.mkdirSync(stagedOwner, { mode: 0o700 });
        for (const [file, bytes] of [[path.join(stagedCatalog, "notes.json"), notesBytes], [path.join(stagedOwner, "desktop.json"), desktopBytes]]) {
            AtomicFile.writeFile(file, bytes, privateMode);
            checkedBytes(file, bytes);
        }
        desktop.read(stagedOwner);
        notes.read(stagedCatalog);
        // A crash before this publish leaves no usable restored data home.
        fs.renameSync(staged, dataHome);
        return { dataHome, catalogDirectory: path.join(dataHome, "catalog"), ...summary };
    } catch (error) { fs.rmSync(reservation, { recursive: true, force: true }); throw error; }
    finally { desktopBytes.fill(0); notesBytes.fill(0); }
}

module.exports = { exportState, verifyState, restoreState, readOwnerStateKey: codec.readKey };
