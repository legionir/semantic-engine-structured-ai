"use strict";

// Unmounted, single private directory and one exact App installation revision.
// This records intent and observations. It never starts, signals or adopts a
// process, issues credentials, changes the catalog, or modifies App data.
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const AtomicFile = require("../persistence/AtomicFile");
const RunLock = require("../persistence/RunLock");
const { ContractError } = require("./Contracts");
const { requireReady } = require("./StoreGuard");

const FILE = "app-lifecycle.v1.json";
const LIMIT = 4096;
const ids = ["catalogId", "installationId", "projectId", "lifecycleId", "rootId", "rootGeneration"];
const digests = ["manifestDigest", "imageDigest"];
const bindingKeys = [...ids, ...digests];
const token = /^[A-Za-z0-9][A-Za-z0-9_-]{0,95}(?![\s\S])/;
const digest = /^[a-f0-9]{64}(?![\s\S])/;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}(?![\s\S])/;
const transitions = Object.freeze({
    start: ["stopped", "running"], resume: ["suspended", "running"],
    stop: ["running", "stopped"], suspend: ["running", "suspended"]
});
const exact = (x, keys) => x && Object.getPrototypeOf(x) === Object.prototype && Reflect.ownKeys(x).length === keys.length &&
    keys.every(key => Object.hasOwn(Object.getOwnPropertyDescriptor(x, key) || {}, "value"));
const matches = (re, x) => typeof x === "string" && re.test(x);
const equal = (a, b, keys) => keys.every(key => a[key] === b[key]);
const bound = x => exact(x, bindingKeys) && ids.every(key => matches(token, x[key])) && digests.every(key => matches(digest, x[key]));
const op = x => typeof x === "string" && Object.hasOwn(transitions, x);
const rev = x => Number.isSafeInteger(x) && x >= 0;
const fail = (code = "OS_APP_LIFECYCLE_CONFLICT") => new ContractError(code, "The exact private App lifecycle change could not be recorded.");
const bad = () => fail("OS_APP_LIFECYCLE_STORE");
const gc = ["timelineId", "revision"];
const intentKeys = ["requestId", "action", "launchId"];
const receiptKeys = [...intentKeys, "observed", "evidenceId"];

function check(state, directory) {
    if (!exact(state, ["schemaVersion", "directory", "binding", ...gc, "mode", "launchId", "pending", "last"]) ||
        state.schemaVersion !== 1 || state.directory !== directory || !bound(state.binding) || !matches(uuid, state.timelineId) || !rev(state.revision) ||
        !["stopped", "running", "suspended"].includes(state.mode) ||
        (state.mode === "running" ? !matches(uuid, state.launchId) : state.launchId !== null)) throw bad();
    if (state.pending !== null && (!validIntent(state.pending, intentKeys) || transitions[state.pending.action][0] !== state.mode ||
        (state.mode === "running" && state.pending.launchId !== state.launchId))) throw bad();
    if (state.last !== null && (!validIntent(state.last, receiptKeys) || !validEvidence(state.last) ||
        (state.last.observed === "running" ? state.mode !== "running" || state.launchId !== state.last.launchId :
            state.mode !== (transitions[state.last.action][1] === "running" ? transitions[state.last.action][0] : transitions[state.last.action][1])))) throw bad();
    if ((state.revision % 2 === 1) !== (state.pending !== null) || (state.revision < 2) !== (state.last === null) ||
        (state.revision < 2 && state.mode !== "stopped") || (state.pending && state.pending.requestId === state.last?.requestId)) throw bad();
    return state;
}

function validIntent(value, keys) {
    return exact(value, keys) && matches(uuid, value.requestId) && op(value.action) && matches(uuid, value.launchId);
}

function validEvidence(value) {
    return matches(uuid, value.evidenceId) && (value.observed === "absent" ||
        (value.observed === "running" && transitions[value.action][1] === "running"));
}

function directoryId(root) {
    const stat = fs.lstatSync(root, { bigint: true });
    if (!stat.isDirectory() || fs.realpathSync(root) !== root || !stat.ino ||
        (typeof process.getuid === "function" && (stat.uid !== BigInt(process.getuid()) || (stat.mode & 0o077n)))) throw bad();
    requireReady(root);
    return `${stat.dev}:${stat.ino}`;
}

function regular(stat) {
    return stat.isFile() && stat.nlink === 1n && stat.size > 0n && stat.size <= BigInt(LIMIT) &&
        (typeof process.getuid !== "function" || (stat.uid === BigInt(process.getuid()) && (stat.mode & 0o077n) === 0n));
}

function readState(root, id) {
    const file = path.join(root, FILE);
    let first;
    try { first = fs.lstatSync(file, { bigint: true }); }
    catch (error) { if (error.code === "ENOENT") return null; throw error; }
    if (!regular(first)) throw bad();
    const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0));
    try {
        const opened = fs.fstatSync(fd, { bigint: true });
        const keys = ["dev", "ino", "size", "mtimeNs", "ctimeNs"];
        if (!regular(opened) || !equal(first, opened, keys)) throw bad();
        const buffer = Buffer.alloc(Number(opened.size) + 1);
        let length = 0;
        while (length < buffer.length) {
            const n = fs.readSync(fd, buffer, length, buffer.length - length, length);
            if (!n) break;
            length += n;
        }
        if (BigInt(length) !== opened.size || !equal(opened, fs.fstatSync(fd, { bigint: true }), keys)) throw bad();
        try { return check(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, length))), id); }
        catch { throw bad(); }
    } finally { fs.closeSync(fd); }
}

function view(state) {
    const { timelineId, revision, mode, launchId, pending, last } = state;
    return { timelineId, revision, mode, launchId, pending: pending && { ...pending }, last: last && { ...last } };
}

function withJournal(root, binding, change) {
    if (typeof root !== "string" || !path.isAbsolute(root) || !bound(binding)) throw fail();
    const id = directoryId(root);
    const unlock = RunLock.acquire(root, { owner: "agent-os-private-lifecycle" });
    try {
        if (id !== directoryId(root)) throw bad();
        const old = readState(root, id);
        if (old && !equal(old.binding, binding, bindingKeys)) throw fail();
        const next = change(old, id);
        if (next !== old) {
            const bytes = Buffer.from(`${JSON.stringify(check(next, id))}\n`);
            if (bytes.length > LIMIT || id !== directoryId(root)) throw bad();
            AtomicFile.writeFile(path.join(root, FILE), bytes, { mode: 0o600, fsync: true, syncDir: true });
        }
        return view(next);
    } finally { unlock(); }
}

function initialize(root, binding) {
    return withJournal(root, binding, (old, directory) => old || { schemaVersion: 1, directory,
        binding: Object.fromEntries(bindingKeys.map(key => [key, binding[key]])), timelineId: randomUUID(), revision: 0,
        mode: "stopped", launchId: null, pending: null, last: null });
}

function inspect(root, binding) {
    return withJournal(root, binding, old => { if (!old) throw fail(); return old; });
}

function requireGuard(input, keys) {
    if (!exact(input, keys) || !matches(uuid, input.timelineId) || !rev(input.revision) || !matches(uuid, input.requestId) || !op(input.action)) throw fail();
}

function recordIntent(root, binding, input) {
    requireGuard(input, [...gc, "requestId", "action"]);
    const { requestId, action } = input;
    return withJournal(root, binding, old => {
        if (old?.timelineId !== input.timelineId) throw fail();
        const known = old.pending || old.last;
        const delta = old.pending ? 1 : 2;
        if (known?.requestId === requestId && known.action === action && old.revision - delta === input.revision) return old;
        if (old.pending || old.last?.requestId === requestId || old.revision !== input.revision ||
            old.revision >= Number.MAX_SAFE_INTEGER - 1 || transitions[action][0] !== old.mode) throw fail();
        return { ...old, revision: old.revision + 1, pending: { requestId, action, launchId: old.launchId || randomUUID() } };
    });
}

// Caller must independently authenticate an observation of the entire exact
// launch, including its descendants. Strings/PIDs/exit codes are not proof.
// Ambiguous observations are deliberately not recordable; retain the intent.
function recordObservation(root, binding, input) {
    requireGuard(input, [...gc, ...receiptKeys]);
    if (!matches(uuid, input.launchId) || !validEvidence(input)) throw fail();
    return withJournal(root, binding, old => {
        if (old?.timelineId !== input.timelineId) throw fail();
        if (!old.pending && old.revision - 1 === input.revision && old.last && equal(old.last, input, receiptKeys)) return old;
        if (!old.pending || old.revision !== input.revision || !equal(old.pending, input, intentKeys)) throw fail();
        const [from, to] = transitions[input.action];
        const mode = input.observed === "absent" && to === "running" ? from : to;
        return { ...old, revision: old.revision + 1, pending: null, mode, launchId: mode === "running" ? input.launchId : null,
            last: Object.fromEntries(receiptKeys.map(key => [key, input[key]])) };
    });
}

module.exports = { initialize, inspect, recordIntent, recordObservation };
