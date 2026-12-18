"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { ContractError } = require("./Contracts");
const AtomicFile = require("../persistence/AtomicFile");
const { diagnosticKeys, parse } = require("../config/ScopedSettings");
const { filterProjectSettings } = require("../projects/WorkspaceTrust");
const { registry, createProjectContext } = require("../projects");
const { PROJECT_VERSION, overlayFor } = require("../projects/WorkspaceProfile");
const { checkedBytes, privateMode, publishBackup, publishCheckedBytes, readEnvelope } = require("./BackupFiles");
const encrypted = require("./ProjectTuningEncryption");

const BUNDLE_KIND = "project-tuning";
const FILE_SUFFIX = ".agent-os-project-settings.json";
const MAX_PROFILE = 1024 * 1024;
const MAX_PAYLOAD = 4096;
const MAX_ENVELOPE = MAX_PAYLOAD + 512;
const KEYS = new Set(diagnosticKeys);
const bad = (code, text) => new ContractError(`OS_PROJECT_SETTINGS_${code}`, text);
const changed = () => bad("SOURCE_CHANGED", "Project settings changed while being read. Stop writers and try again.");
const invalidProfile = () => bad("PROFILE_INVALID", "A project profile is unreadable, unsupported or larger than 1 MiB. No backup was published.");
const invalidBundle = () => bad("BACKUP_INVALID", "Invalid project settings backup. No workspace was restored.");
const object = item => item !== null && typeof item === "object" && !Array.isArray(item);
const id = value => typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(value);
const pathKey = name => process.platform === "win32" ? path.resolve(name).toLowerCase() : path.resolve(name);
const signature = info => [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(":");

function exactProject(projectId) {
    if (!id(projectId)) throw bad("PROJECT_REQUIRED", "Specify one exact registered project ID.");
    try {
        const item = registry().get(projectId);
        if (item.id !== projectId || item.synthetic === true || !path.isAbsolute(item.rootPath)) throw new Error("Not exact");
        if (!fs.lstatSync(item.rootPath).isDirectory() || pathKey(fs.realpathSync(item.rootPath)) !== pathKey(item.rootPath)) throw new Error("Workspace missing");
        const context = createProjectContext(item);
        const { workspaceFile, centralFile } = overlayFor(projectId, item.rootPath);
        if (!centralFile || pathKey(centralFile) !== pathKey(path.join(context.dataRoot, "project.json"))) throw new Error("Not exact");
        return { workspace: item.rootPath, files: [...new Set([workspaceFile, centralFile])] };
    } catch {
        throw bad("PROJECT_REQUIRED", "The exact registered project could not be resolved. No default project was used.");
    }
}

function capture(file) {
    let selected;
    try {
        const parent = path.dirname(file);
        if (!fs.lstatSync(parent).isDirectory() || pathKey(fs.realpathSync(parent)) !== pathKey(parent)) throw invalidProfile();
        selected = fs.lstatSync(file, { bigint: true });
    } catch (error) {
        if (error.code === "ENOENT") return { stamp: null, settings: {} };
        throw invalidProfile();
    }
    let fd;
    try {
        if (!selected.isFile() || selected.size > BigInt(MAX_PROFILE) || pathKey(fs.realpathSync(file)) !== pathKey(file)) throw invalidProfile();
        fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0));
        const start = fs.fstatSync(fd, { bigint: true });
        if (!start.isFile() || signature(start) !== signature(selected)) throw changed();
        const bytes = Buffer.alloc(Number(start.size) + 1);
        let length = 0;
        while (length < bytes.length) {
            const n = fs.readSync(fd, bytes, length, bytes.length - length);
            if (n === 0) break;
            length += n;
        }
        if (length !== Number(start.size) || signature(start) !== signature(fs.fstatSync(fd, { bigint: true }))) throw changed();
        const raw = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, length)));
        if (!object(raw) || (Object.hasOwn(raw, "version") && raw.version !== PROJECT_VERSION) ||
            (Object.hasOwn(raw, "settings") && !object(raw.settings))) throw invalidProfile();
        const stamp = signature(start) + ":" + createHash("sha256").update(bytes.subarray(0, length)).digest("hex");
        return { stamp, settings: raw.settings ?? {} };
    } catch (error) {
        if (error instanceof ContractError) throw error;
        throw invalidProfile();
    } finally { if (fd !== undefined) fs.closeSync(fd); }
}

function tuning(settings, canonical) {
    if (!object(settings)) throw invalidBundle();
    const entries = [];
    if (canonical && Object.keys(settings).some(key => !KEYS.has(key))) throw invalidBundle();
    for (const key of diagnosticKeys) {
        if (!Object.hasOwn(settings, key)) continue;
        const raw = settings[key];
        const value = parse(key, raw);
        if (value === undefined || !Object.hasOwn(filterProjectSettings({ [key]: value }).allowed, key) ||
            (canonical && value !== raw)) {
            if (canonical) throw invalidBundle();
            throw bad("TUNING_INVALID", `The chosen project's effective file layer contains an invalid ${key} override. No backup was published.`);
        }
        entries.push([key, value]);
    }
    return Object.fromEntries(entries);
}

function readProjectTuning({ payload, checksum, fileSha256 }) {
    const expected = ["bundleVersion", "kind", "profileVersion", "settings", "sourceProjectId"];
    if (!object(payload) || Object.keys(payload).length !== expected.length || !expected.every(key => Object.hasOwn(payload, key)) ||
        payload.bundleVersion !== 1 || payload.kind !== BUNDLE_KIND || payload.profileVersion !== PROJECT_VERSION || !id(payload.sourceProjectId)) {
        throw invalidBundle();
    }
    const settings = tuning(payload.settings, true);
    const summary = { bundleVersion: 1, kind: BUNDLE_KIND, profileVersion: PROJECT_VERSION, checksum, ...(fileSha256 ? { fileSha256 } : {}),
        sourceProjectId: payload.sourceProjectId, settingCount: Object.keys(settings).length };
    return { settings, summary };
}

function readProjectSettingsBackup(file, expectedFileSha256) {
    return readProjectTuning(readEnvelope(file, MAX_ENVELOPE, expectedFileSha256));
}

function readSealedSettings(file, key) {
    return readProjectTuning(encrypted.openSealed(file, key));
}

function captureProjectTuning(projectId) {
    const first = exactProject(projectId);
    const items = first.files.map(capture);
    const selected = {};
    for (const { settings } of items) {
        for (const key of diagnosticKeys) if (Object.hasOwn(settings, key)) selected[key] = settings[key];
    }
    const settings = tuning(selected, false);
    const second = exactProject(projectId);
    if (JSON.stringify(first) !== JSON.stringify(second) ||
        second.files.some((file, index) => capture(file).stamp !== items[index].stamp)) throw changed();
    return { bundleVersion: 1, kind: BUNDLE_KIND, profileVersion: PROJECT_VERSION, sourceProjectId: projectId, settings };
}

function exportProjectSettings(projectId, target) {
    if (!path.basename(target).endsWith(FILE_SUFFIX)) throw bad("BACKUP_NAME", `Use a backup file ending in ${FILE_SUFFIX}.`);
    const payload = captureProjectTuning(projectId);
    const { checksum } = publishBackup(target, payload, MAX_PAYLOAD, readProjectSettingsBackup);
    return { kind: BUNDLE_KIND, checksum, sourceProjectId: projectId, settingCount: Object.keys(payload.settings).length };
}

function exportSealedProjectSettings(projectId, target, key) {
    encrypted.fileName(target);
    encrypted.privateDirectory(path.dirname(target));
    const payload = captureProjectTuning(projectId);
    const bytes = encrypted.seal(payload, key);
    publishCheckedBytes(target, bytes, staged => readSealedSettings(staged, key));
    return { ...readProjectTuning({ payload, checksum: encrypted.sha256(bytes) }).summary, encryption: "AES-256-GCM/HKDF-SHA256-v1" };
}

function verifyProjectSettings(file) { return readProjectSettingsBackup(file).summary; }

function verifySealedProjectSettings(file, key) {
    encrypted.fileName(file);
    return { ...readSealedSettings(file, key).summary, encryption: "AES-256-GCM/HKDF-SHA256-v1" };
}

function writeNewWorkspace(parent, { settings, summary }) {
    const workspace = fs.mkdtempSync(path.join(parent, "agent-os-tunings-restored-"));
    try {
        const agent = path.join(workspace, ".agent");
        fs.mkdirSync(agent, { mode: 0o700 });
        const stage = path.join(agent, ".profile-staged");
        const final = path.join(agent, "project.json");
        const bytes = Buffer.from(JSON.stringify({ version: PROJECT_VERSION, settings }, null, 2) + "\n");
        AtomicFile.writeFile(stage, bytes, privateMode);
        checkedBytes(stage, bytes);
        fs.linkSync(stage, final);
        fs.unlinkSync(stage);
        return { ...summary, restoredWorkspace: workspace };
    } catch (error) {
        fs.rmSync(workspace, { recursive: true, force: true });
        throw error;
    }
}

function restoreProjectSettings(parent, file, expectedFileSha256) {
    return writeNewWorkspace(parent, readProjectSettingsBackup(file, expectedFileSha256));
}

function restoreSealedProjectSettings(parent, file, key, expected) {
    encrypted.fileName(file);
    encrypted.privateDirectory(parent);
    const verified = readSealedSettings(file, key);
    if (expected !== verified.summary.checksum) throw bad("SEALED_REVIEW", "This is not the encrypted backup you verified. Verify it again before restoring.");
    return writeNewWorkspace(parent, { ...verified, summary: { ...verified.summary, encryption: "AES-256-GCM/HKDF-SHA256-v1" } });
}

module.exports = { exportProjectSettings, verifyProjectSettings, restoreProjectSettings,
    exportSealedProjectSettings, verifySealedProjectSettings, restoreSealedProjectSettings };
