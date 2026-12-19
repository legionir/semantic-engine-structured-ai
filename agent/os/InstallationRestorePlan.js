"use strict";

// Data-only OPS-704 prerequisite. No command, exporter, writer or activation
// calls this module. The plan is not an authorization to publish files.
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { ContractError } = require("./Contracts");
const { parseEnvelope } = require("./BackupFiles");
const { BY_KEY, coerce } = require("../config/SettingsSchema");
const { diagnosticKeys, parse } = require("../config/ScopedSettings");
const { projectRootHash } = require("../projects/ProjectRegistry");

const KIND = "non-secret-installation-settings";
const GLOBAL = Object.freeze(["MAX_ITERATIONS", "MAX_RUN_MS", "RUN_HISTORY_LIMIT"]);
const PROJECT = /^prj-[a-z0-9][a-z0-9-]{0,23}-[a-f0-9]{8}(?![\s\S])/;
const FOLDER = /^[a-z][a-z0-9-]{0,31}(?![\s\S])/;
const MAX_PROJECTS = 32;
// Fixed wire limit, not a runtime tuning. Even 32 maximal typed members
// fit with room for version metadata; no unbounded decode is needed.
const MAX_ARCHIVE_BYTES = 32 * 1024;
const hash = data => createHash("sha256").update(JSON.stringify(data)).digest("hex");
const archiveWire = (payload, checksum = hash(payload)) => Buffer.from(`{"sha256":"${checksum}","payload":${JSON.stringify(payload)}}\n`);
const isMap = value => value && Object.getPrototypeOf(value) === Object.prototype;
const exactKeys = (value, keys) => isMap(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const problem = code => new ContractError(`OS_INSTALL_RESTORE_${code}`, "The non-secret restore plan could not be verified. Nothing was changed.");
const anId = value => typeof value === "string" && PROJECT.test(value);

function projectedSettings(input, allowed, rules) {
    if (!isMap(input)) throw problem("MANIFEST");
    const picked = [];
    for (const [key, value] of Object.entries(input)) {
        try {
            // Only scalar number/boolean types are allowed. Arbitrary text,
            // filenames, secrets, and nested values have no representation.
            if (!allowed.includes(key) || !["number", "boolean"].includes(typeof value) || rules(key, value) !== value ||
                (typeof value === "number" && !Number.isFinite(value))) throw problem("MANIFEST");
        } catch { throw problem("MANIFEST"); }
        picked.push([key, value]);
    }
    return Object.fromEntries(picked);
}

const coreValues = data => projectedSettings(data, GLOBAL, (key, value) => Number.isSafeInteger(value) ? coerce(BY_KEY.get(key), value) : undefined);

function approvedManifest(payload, reviewedDigest) {
    if (!exactKeys(payload, ["version", "kind", "components"]) || payload.version !== 1 || payload.kind !== KIND ||
        !Array.isArray(payload.components) || payload.components.length < 1 || payload.components.length > MAX_PROJECTS + 1) throw problem("MANIFEST");
    const seen = new Set();
    let core;
    const projects = [];
    for (const [index, row] of payload.components.entries()) {
        if (!exactKeys(row, ["kind", "version", "data", "sha256"]) || row.version !== 1) throw problem("MANIFEST");
        if (index === 0 && row.kind === "core-tunings") {
            core = coreValues(row.data);
        } else if (index > 0 && row.kind === "project-tunings" && exactKeys(row.data, ["sourceProjectId", "profileVersion", "settings"]) &&
            row.data.profileVersion === "1" && anId(row.data.sourceProjectId) && !seen.has(row.data.sourceProjectId)) {
            seen.add(row.data.sourceProjectId);
            projects.push({ sourceProjectId: row.data.sourceProjectId, profileVersion: "1", settings: projectedSettings(row.data.settings, diagnosticKeys, parse) });
        } else throw problem("MANIFEST");
        if (row.sha256 !== hash(row.data)) throw problem("INTEGRITY");
    }
    if (typeof reviewedDigest !== "string" || reviewedDigest !== hash(payload)) throw problem("REVIEW");
    return { core, projects };
}

const identify = listed => `${listed.dev}:${listed.ino}:${listed.birthtimeNs}:${listed.ctimeNs}`;

function directoryIdentity(directory) {
    const listed = fs.lstatSync(directory, { bigint: true });
    if (!listed.isDirectory() || fs.realpathSync(directory) !== directory || (listed.mode & 0o077n) !== 0n ||
        listed.uid !== BigInt(process.geteuid())) throw problem("TARGET");
    return identify(listed);
}

function verifyTarget(root, mapping, projects) {
    if (process.platform !== "linux" || typeof root !== "string" || !path.isAbsolute(root) || root !== path.resolve(root) ||
        !Array.isArray(mapping) || mapping.length !== projects.length) throw problem("TARGET");
    const source = new Set(projects.map(item => item.sourceProjectId));
    const folders = new Set(), ids = new Set(), binds = new Map();
    for (const item of mapping) {
        if (!exactKeys(item, ["sourceProjectId", "destinationProjectId", "destinationFolder"]) || !source.delete(item.sourceProjectId) ||
            !anId(item.destinationProjectId) || ids.has(item.destinationProjectId) || typeof item.destinationFolder !== "string" ||
            !FOLDER.test(item.destinationFolder) || folders.has(item.destinationFolder)) throw problem("MAPPING");
        ids.add(item.destinationProjectId);
        folders.add(item.destinationFolder);
        binds.set(item.sourceProjectId, item);
    }
    try {
        const rootIdentity = directoryIdentity(root);
        const workspaceParent = path.join(root, "workspaces");
        const workspaceIdentity = directoryIdentity(workspaceParent);
        const rootEntries = fs.readdirSync(root);
        const workspaceEntries = fs.readdirSync(workspaceParent);
        if (rootEntries.length !== 1 || rootEntries[0] !== "workspaces" || workspaceEntries.length !== folders.size ||
            workspaceEntries.some(entry => !folders.has(entry))) throw problem("TARGET");
        const identities = new Set([rootIdentity, workspaceIdentity]);
        const workspaces = projects.map(project => {
            const lookup = binds.get(project.sourceProjectId);
            const directory = path.join(workspaceParent, lookup.destinationFolder);
            const identity = directoryIdentity(directory);
            if (!lookup.destinationProjectId.endsWith(`-${projectRootHash(directory)}`) || lookup.destinationProjectId === project.sourceProjectId ||
                fs.readdirSync(directory).length || identities.has(identity)) throw problem("MAPPING");
            identities.add(identity);
            return { ...project, destinationProjectId: lookup.destinationProjectId, directory, identity };
        });
        if (directoryIdentity(root) !== rootIdentity || directoryIdentity(workspaceParent) !== workspaceIdentity ||
            workspaces.some(entry => directoryIdentity(entry.directory) !== entry.identity)) throw problem("TARGET");
        return { rootIdentity, workspaceIdentity, workspaces };
    } catch (error) {
        if (error instanceof ContractError) throw error;
        throw problem("TARGET");
    }
}

function planFreshRestore(payload, reviewedDigest, targetRoot, mapping) {
    const { core, projects } = approvedManifest(payload, reviewedDigest);
    const target = verifyTarget(targetRoot, mapping, projects);
    const plan = { version: 1, kind: KIND, reviewedDigest, targetRoot, core, ...target };
    return { ...plan, targetDigest: hash(plan) };
}

// Keep reviewed directories open while this process reviews a plan. An
// unlinked inode can otherwise be recycled with indistinguishable timestamps.
// This still does not fence a later writer or permit cross-process publication.
function beginFreshRestoreReview(payload, reviewedDigest, targetRoot, mapping) {
    const plan = planFreshRestore(payload, reviewedDigest, targetRoot, mapping);
    const descriptors = [];
    let closed = false;
    const close = () => {
        if (closed) return;
        closed = true;
        for (const [fd] of descriptors.splice(0)) fs.closeSync(fd);
    };
    const dirs = [[targetRoot, plan.rootIdentity], [path.join(targetRoot, "workspaces"), plan.workspaceIdentity],
        ...plan.workspaces.map(row => [row.directory, row.identity])];
    const recheck = () => {
        if (closed || descriptors.some(([fd, identity]) => identify(fs.fstatSync(fd, { bigint: true })) !== identity)) throw problem("TARGET_CHANGED");
        const current = planFreshRestore(payload, reviewedDigest, targetRoot, mapping);
        if (current.targetDigest !== plan.targetDigest) throw problem("TARGET_CHANGED");
        return current;
    };
    try {
        for (const [directory, identity] of dirs) {
            const fd = fs.openSync(directory, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW);
            descriptors.push([fd, identity]);
        }
        return { plan: recheck(), recheck, close };
    } catch (error) {
        close();
        if (error instanceof ContractError) throw error;
        throw problem("TARGET_CHANGED");
    }
}

// Unmounted byte boundary for a later transport. No file path is accepted:
// the byte image is copied once, hashed and parsed. Only its decoded data
// and verified digest are retained in this read-only review.
function beginFreshRestoreArchiveReview(bytes, expectedFileSha256, targetRoot, mapping) {
    if (!Buffer.isBuffer(bytes) || bytes.length < 1 || bytes.length > MAX_ARCHIVE_BYTES) throw problem("ARCHIVE");
    const archive = Buffer.from(bytes);
    const fileSha256 = createHash("sha256").update(archive).digest("hex");
    if (fileSha256 !== expectedFileSha256) throw problem("ARCHIVE_REVIEW");
    let record;
    try { record = parseEnvelope(archive, MAX_ARCHIVE_BYTES); }
    catch { throw problem("ARCHIVE"); }
    const { payload, checksum } = record;
    const wire = archiveWire(payload, checksum);
    // Reject duplicate keys, alternate encodings and extra bytes rather than
    // relying on which interpretation a parser or review UI would present.
    if (!wire.equals(archive)) throw problem("ARCHIVE");
    const review = beginFreshRestoreReview(payload, checksum, targetRoot, mapping);
    return { fileSha256, plan: review.plan, recheck: review.recheck, close: review.close };
}

// Unmounted encoder for already-projected typed data. It reads and publishes
// nothing, and does not take or release any source-writer fence.
function encodeInstallationTunings(core, projects) {
    if (!Array.isArray(projects) || projects.length > MAX_PROJECTS) throw problem("MANIFEST");
    const member = (kind, data) => ({ kind, version: 1, data, sha256: hash(data) });
    const components = [member("core-tunings", coreValues(core))];
    const seen = new Set();
    for (const input of projects) {
        if (!exactKeys(input, ["sourceProjectId", "settings"]) || !anId(input.sourceProjectId) || seen.has(input.sourceProjectId)) throw problem("MANIFEST");
        seen.add(input.sourceProjectId);
        components.push(member("project-tunings", { sourceProjectId: input.sourceProjectId, profileVersion: "1",
            settings: projectedSettings(input.settings, diagnosticKeys, parse) }));
    }
    const bytes = archiveWire({ version: 1, kind: KIND, components });
    if (bytes.length > MAX_ARCHIVE_BYTES) throw problem("ARCHIVE");
    return bytes;
}

module.exports = { KIND, CORE_TUNING_KEYS: GLOBAL, MAX_PROJECTS, planFreshRestore, beginFreshRestoreReview, beginFreshRestoreArchiveReview, encodeInstallationTunings };
