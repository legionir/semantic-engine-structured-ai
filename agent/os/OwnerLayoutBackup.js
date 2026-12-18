"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { ContractError } = require("./Contracts");
const AtomicFile = require("../persistence/AtomicFile");
const desktop = require("./OwnerDesktop");
const { checkedBytes, invalid, privateMode, publishBackup, readEnvelope } = require("./BackupFiles");

const maxPayload = desktop.MAX_BYTES + 256;
const maxEnvelope = maxPayload + 512;
const format = "agent-os-owner-desktop";
const suffix = ".agent-os-owner-backup.json";

function snapshot(file, expectedFileSha256) {
    const { payload, checksum, fileSha256 } = readEnvelope(file, maxEnvelope, expectedFileSha256);
    if (Object.keys(payload).length !== 3 || payload.format !== format || payload.bundleVersion !== 1 || !Object.hasOwn(payload, "desktop")) throw invalid();
    let data;
    try { data = desktop.checked(payload.desktop); }
    catch (error) {
        if (["OS_OWNER_DESKTOP_CORRUPT", "OS_OWNER_DESKTOP_INVALID"].includes(error.code)) throw invalid();
        throw error;
    }
    const bytes = Buffer.from(`${JSON.stringify(data)}\n`);
    if (bytes.length > desktop.MAX_BYTES) throw invalid();
    return { bytes, summary: { format, bundleVersion: 1, checksum, fileSha256, desktopVersion: data.schemaVersion, revision: data.revision } };
}

function exportLayout(dataHome, file) {
    if (!path.basename(file).toLowerCase().endsWith(suffix)) throw new ContractError("OS_BACKUP_NAME", `Backup names must end in ${suffix}.`);
    const data = desktop.read(desktop.atDataHome(dataHome));
    if (data.revision === 0) throw new ContractError("OS_OWNER_LAYOUT_NOT_SAVED", "There is no saved owner Desktop layout to back up.");
    return publishBackup(file, { format, bundleVersion: 1, desktop: data }, maxPayload, snapshot);
}

function verifyLayout(file) { return snapshot(file).summary; }

function restoreLayout(parent, file, expectedFileSha256) {
    const { bytes, summary } = snapshot(file, expectedFileSha256);
    const dataHome = fs.mkdtempSync(path.join(parent, "agent-os-restored-layout-"));
    try {
        // Until the final rename, the Core can only see that no saved
        // layout exists here. No live or explicitly named home is changed.
        const stage = path.join(dataHome, ".agent-os-owner-staged");
        fs.mkdirSync(stage, { mode: 0o700 });
        const target = path.join(stage, "desktop.json");
        AtomicFile.writeFile(target, bytes, privateMode);
        checkedBytes(target, bytes);
        desktop.read(stage); // Apply the same file permissions and reader as the live view.
        fs.renameSync(stage, desktop.atDataHome(dataHome));
        return { dataHome, ...summary };
    } catch (error) {
        fs.rmSync(dataHome, { recursive: true, force: true });
        throw error;
    }
}

module.exports = { exportLayout, verifyLayout, restoreLayout };
