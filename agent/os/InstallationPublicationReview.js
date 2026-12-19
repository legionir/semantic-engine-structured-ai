"use strict";

// Unmounted Linux destination readback. Trusted review must come from the
// held, verified image *before* the publish attempt, never from the installed
// receipt under inspection. Nothing here writes, publishes, retries or boots.
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { ContractError } = require("./Contracts");
const { MAX_PROJECTS } = require("./InstallationRestorePlan");

const RECEIPT = ".agent-os-installation-receipt.json";
const CORE = "settings-overrides.json";
const projectPath = /^projects\/(prj-[a-z0-9][a-z0-9-]{0,23}-[a-f0-9]{8})\/project\.json(?![\s\S])/;
const folder = /^[a-z][a-z0-9-]{0,31}(?![\s\S])/;
const hex = /^[a-f0-9]{64}(?![\s\S])/;
const MAX_BYTES = 32 * 1024;
const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");
const fileHash = value => typeof value === "string" && hex.test(value);
const exact = (value, keys) => value && Object.getPrototypeOf(value) === Object.prototype && Reflect.ownKeys(value).length === keys.length &&
    keys.every(key => Object.hasOwn(Object.getOwnPropertyDescriptor(value, key) || {}, "value"));
const invalid = () => new ContractError("OS_INSTALL_PUBLICATION_READBACK", "The reviewed installation publication could not be verified. Nothing was changed.");

const rootStamp = s => `${s.dev}:${s.ino}:${s.birthtimeNs}`;
const dirStamp = s => `${rootStamp(s)}:${s.ctimeNs}`;
const fileStamp = s => `${dirStamp(s)}:${s.mode}:${s.uid}:${s.nlink}:${s.size}:${s.mtimeNs}`;
const rootDigest = (root, identity) => sha256(JSON.stringify([root, identity]));
const address = fd => `/proc/self/fd/${fd}`;
const stat = fd => fs.fstatSync(fd, { bigint: true });

// Here the plan is the internal held plan and the receipt is its reviewed
// planned bytes, not the installed receipt. The root's ctime is expected to
// change on publish; the workspace and workspace parent should not change.
function publicationRecord(plan, receipt, archiveSha256) {
    const workspaces = plan.workspaces.map(row => ({ folder: path.basename(row.directory), directorySha256: sha256(row.identity) }));
    return { schemaVersion: 1, archiveSha256, targetDigest: plan.targetDigest, receiptSha256: sha256(receipt),
        rootSha256: rootDigest(plan.targetRoot, plan.rootIdentity.split(":").slice(0, 3).join(":")),
        workspaceParentSha256: sha256(plan.workspaceIdentity), workspaces };
}

function validRecord(record) {
    const keys = ["archiveSha256", "targetDigest", "receiptSha256", "rootSha256", "workspaceParentSha256"];
    if (!exact(record, ["schemaVersion", ...keys, "workspaces"]) || record.schemaVersion !== 1 || !keys.every(key => fileHash(record[key])) ||
        !Array.isArray(record.workspaces) || record.workspaces.length > MAX_PROJECTS) return false;
    const seen = new Set();
    for (const row of record.workspaces) {
        if (!exact(row, ["folder", "directorySha256"]) || typeof row.folder !== "string" || !folder.test(row.folder) ||
            !fileHash(row.directorySha256) || seen.has(row.folder)) return false;
        seen.add(row.folder);
    }
    return true;
}

function entries(directory, cap) {
    const handle = fs.opendirSync(address(directory));
    const found = [];
    try {
        for (let row; (row = handle.readSync()) !== null;) {
            if (found.length >= cap) throw invalid();
            found.push(row.name);
        }
    } finally { handle.closeSync(); }
    return found.sort();
}

function sameEntries(directory, expected) {
    return JSON.stringify(entries(directory, expected.length)) === JSON.stringify([...expected].sort());
}

function bytes(parent, name, seen) {
    const fd = fs.openSync(`${address(parent)}/${name}`, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    try {
        const before = stat(fd);
        if (!before.isFile() || before.nlink !== 1n || before.uid !== BigInt(process.geteuid()) || (before.mode & 0o7177n) ||
            before.size < 1n || before.size > BigInt(MAX_BYTES) || before.dev !== stat(parent).dev) throw invalid();
        const buffer = Buffer.alloc(Number(before.size) + 1);
        let offset = 0;
        while (offset < buffer.length) {
            const length = fs.readSync(fd, buffer, offset, buffer.length - offset, offset);
            if (!length) break;
            offset += length;
        }
        const observed = fileStamp(before);
        if (BigInt(offset) !== before.size || observed !== fileStamp(stat(fd))) throw invalid();
        seen.push([fd, observed, fileStamp]);
        return buffer.subarray(0, offset);
    } catch (error) { fs.closeSync(fd); throw error; }
}

function members(receipt, review) {
    if (sha256(receipt) !== review.receiptSha256) throw invalid();
    const payload = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(receipt));
    if (!exact(payload, ["version", "kind", "archiveSha256", "targetDigest", "plannedFiles"]) || payload.version !== 1 ||
        payload.kind !== "agent-os-non-secret-installation-stage" || payload.archiveSha256 !== review.archiveSha256 || payload.targetDigest !== review.targetDigest ||
        !Array.isArray(payload.plannedFiles) || payload.plannedFiles.length !== 1 + review.workspaces.length) throw invalid();
    const projects = new Map();
    let core;
    for (const [index, row] of payload.plannedFiles.entries()) {
        if (!exact(row, ["name", "sha256"]) || typeof row.name !== "string" || !fileHash(row.sha256)) throw invalid();
        if (!index && row.name === CORE) { core = row.sha256; continue; }
        const id = projectPath.exec(row.name)?.[1];
        if (!index || !id || projects.has(id)) throw invalid();
        projects.set(id, row.sha256);
    }
    return { core, projects };
}

function reconcileInstallationPublication(targetRoot, review) {
    if (process.platform !== "linux" || typeof targetRoot !== "string" || !path.isAbsolute(targetRoot) || !validRecord(review)) throw invalid();
    const seen = [];
    try {
        if (fs.realpathSync(targetRoot) !== targetRoot) throw invalid();
        function open(directory, device) {
            const fd = fs.openSync(directory, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_DIRECTORY);
            try {
                const item = stat(fd);
                if (!item.isDirectory() || item.uid !== BigInt(process.geteuid()) || (item.mode & 0o7077n) ||
                    (device !== undefined && device !== item.dev)) throw invalid();
                seen.push([fd, dirStamp(item), dirStamp]);
                return fd;
            } catch (error) { fs.closeSync(fd); throw error; }
        }
        const root = open(targetRoot), rootInfo = stat(root);
        if (rootDigest(targetRoot, rootStamp(rootInfo)) !== review.rootSha256) throw invalid();
        const parent = open(`${address(root)}/workspaces`, rootInfo.dev);
        if (sha256(dirStamp(stat(parent))) !== review.workspaceParentSha256 || !sameEntries(parent, review.workspaces.map(row => row.folder))) throw invalid();
        for (const row of review.workspaces) {
            const workspace = open(`${address(parent)}/${row.folder}`, rootInfo.dev);
            if (sha256(dirStamp(stat(workspace))) !== row.directorySha256 || !sameEntries(workspace, [])) throw invalid();
        }
        const top = entries(root, 2);
        let readback;
        if (top.length === 1 && top[0] === "workspaces") {
            readback = { outcome: "not-present" };
        } else {
            if (top.length !== 2 || top[0] !== "installation" || top[1] !== "workspaces") throw invalid();
            const installed = open(`${address(root)}/installation`, rootInfo.dev);
            const { core, projects } = members(bytes(installed, RECEIPT, seen), review);
            if (!sameEntries(installed, [RECEIPT, CORE, ...(projects.size ? ["projects"] : [])]) || sha256(bytes(installed, CORE, seen)) !== core) throw invalid();
            if (projects.size) {
                const directory = open(`${address(installed)}/projects`, rootInfo.dev);
                if (!sameEntries(directory, [...projects.keys()])) throw invalid();
                for (const [id, hash] of projects) {
                    const memberDir = open(`${address(directory)}/${id}`, rootInfo.dev);
                    if (!sameEntries(memberDir, ["project.json"]) || sha256(bytes(memberDir, "project.json", seen)) !== hash) throw invalid();
                }
            }
            readback = { outcome: "verified-present", archiveSha256: review.archiveSha256, targetDigest: review.targetDigest,
                receiptSha256: review.receiptSha256, files: 2 + projects.size };
        }
        if (dirStamp(fs.lstatSync(targetRoot, { bigint: true })) !== dirStamp(rootInfo) || fs.realpathSync(targetRoot) !== targetRoot ||
            seen.some(([fd, identity, identify]) => identify(stat(fd)) !== identity)) throw invalid();
        return readback;
    } catch { throw invalid(); }
    finally { for (const [fd] of seen.reverse()) fs.closeSync(fd); }
}

module.exports = { RECEIPT, publicationRecord, reconcileInstallationPublication };
