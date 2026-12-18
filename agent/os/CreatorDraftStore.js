"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const AtomicFile = require("../persistence/AtomicFile");
const RunLock = require("../persistence/RunLock");
const { privateMode } = require("./BackupFiles");
const { ContractError } = require("./Contracts");
const { requireReady } = require("./StoreGuard");

const MAX_DRAFTS = 100;
const MAX_BYTES = 1024 * 1024;
const opaqueOwner = /^[a-f0-9]{64}$/;
const revision = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}(?![\s\S])/;
const badRoot = () => new ContractError("OS_CREATOR_STORAGE", "Use an existing private creator workspace directory on Linux.");
const corrupt = () => new ContractError("OS_CREATOR_STORAGE", "This creator workspace cannot be read. Nothing was changed.");
const conflict = () => new ContractError("OS_CREATOR_OCCUPIED", "You already have a draft with this package ID. It was not changed.");
const full = () => new ContractError("OS_CREATOR_FULL", "The private draft limit was reached. Nothing was changed.");

function privateDir(root) {
    const stat = fs.lstatSync(root, { bigint: true, throwIfNoEntry: false });
    if (!stat?.isDirectory() || stat.uid !== BigInt(process.getuid()) || (stat.mode & 0o077n)) throw badRoot();
    return `${stat.dev}:${stat.ino}`;
}

function readBytes(file) {
    let fd;
    try { fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK); }
    catch (error) { if (error.code === "ENOENT") return null; throw corrupt(); }
    try {
        const stat = fs.fstatSync(fd);
        if (!stat.isFile() || stat.uid !== process.getuid() || (stat.mode & 0o077) || stat.nlink !== 1 || stat.size > MAX_BYTES) throw corrupt();
        const data = Buffer.alloc(stat.size + 1);
        let length = 0;
        while (length < data.length) {
            const n = fs.readSync(fd, data, length, data.length - length, length);
            if (!n) break;
            length += n;
        }
        if (length !== stat.size) throw corrupt();
        return data.subarray(0, length);
    } finally { fs.closeSync(fd); }
}

function read(file, owner, validatePayload) {
    const bytes = readBytes(file);
    if (!bytes) return { schemaVersion: 1, owner, drafts: [] };
    let state;
    try { state = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); }
    catch (error) { if (error instanceof SyntaxError || error.code === "ERR_ENCODING_INVALID_ENCODED_DATA") throw corrupt(); throw error; }
    if (!state || Object.keys(state).length !== 3 || state.schemaVersion !== 1 || state.owner !== owner ||
        !Array.isArray(state.drafts) || state.drafts.length > MAX_DRAFTS) throw corrupt();
    const seen = new Set();
    for (const row of state.drafts) {
        if (!row || Object.keys(row).length !== 2 || typeof row.revision !== "string" || !revision.test(row.revision)) throw corrupt();
        try { validatePayload(row.payload); }
        catch (error) { if (error instanceof ContractError) throw corrupt(); throw error; }
        const id = row.payload.definition.id;
        if (seen.has(id)) throw corrupt();
        seen.add(id);
    }
    return state;
}

function privateCreatorStore(directory) {
    if (process.platform !== "linux" || typeof directory !== "string" || !path.isAbsolute(directory)) throw badRoot();
    const initial = privateDir(directory);
    const root = fs.realpathSync(directory);
    function checkRoot() {
        if (privateDir(root) !== initial) throw badRoot();
        requireReady(root);
    }
    function fileFor(owner) {
        if (typeof owner !== "string" || owner.length !== 64 || !opaqueOwner.test(owner)) throw new TypeError("Verified owner required.");
        return path.join(root, `${owner}.creator-drafts.json`);
    }
    return {
        binding: JSON.stringify([root, initial]),
        list(owner, validatePayload) {
            checkRoot();
            return read(fileFor(owner), owner, validatePayload).drafts;
        },
        add(owner, payload, validatePayload, recheck) {
            checkRoot();
            const file = fileFor(owner);
            const release = RunLock.acquire(root, { owner: "agent-os-creator-drafts" });
            try {
                checkRoot();
                const state = read(file, owner, validatePayload);
                recheck();
                if (state.drafts.some(row => row.payload.definition.id === payload.definition.id)) throw conflict();
                if (state.drafts.length >= MAX_DRAFTS) throw full();
                const row = { revision: randomUUID(), payload };
                state.drafts.push(row);
                const bytes = Buffer.from(JSON.stringify(state) + "\n");
                if (bytes.length > MAX_BYTES) throw full();
                AtomicFile.writeFile(file, bytes, privateMode);
                return row;
            } finally { release(); }
        }
    };
}

module.exports = { privateCreatorStore, conflict };
