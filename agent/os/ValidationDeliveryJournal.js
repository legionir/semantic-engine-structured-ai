"use strict";

// Unmounted proof contract for one existing pure validation completion and one
// fixed synthetic receiver. This journal has no callbacks, send, scheduler,
// new Task, Worker authority, network or external effect.
const { randomUUID } = require("node:crypto");
const { ContractError } = require("./Contracts");
const { validTime } = require("./TaskHistory");
const queue = require("./TaskStore");
const { withPrivateSnapshot } = require("./PrivateJournalSnapshot");
const { names } = require("./ValidationEvents");

const receiver = "local-validation-journal-fixture";
const maxAttempts = 3;
const targetFields = ["projectId", "runId", "taskId", "eventId", "viewId"];
const attemptFields = ["id", "requestId", "startedAt", "receipt"];
const receiptFields = ["outcome", "evidenceId", "recordedAt"];
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}(?![\s\S])/;
const validUuid = x => typeof x === "string" && uuid.test(x);
const comparable = (a, b, fields) => fields.every(key => a[key] === b[key]);
const exact = (x, keys) => x && Object.getPrototypeOf(x) === Object.prototype && Reflect.ownKeys(x).length === keys.length &&
    keys.every(key => Object.hasOwn(Object.getOwnPropertyDescriptor(x, key) || {}, "value"));
const shape = (target, keys) => exact(target, keys) && keys.every(key => typeof target[key] === "string" && target[key].length > 0 && target[key].length <= 100);
const outcome = value => value === "acknowledged" || value === "confirmed-not-accepted";
const refused = () => new ContractError("OS_VALIDATION_DELIVERY_CONFLICT", "No exact private completion delivery change was recorded.");
const bad = () => new ContractError("OS_VALIDATION_DELIVERY_STORE", "The private completion delivery journal is invalid.");

function check(state, directory) {
    if (!exact(state, ["schemaVersion", "directory", "receiver", "journalId", "target", "viewRecordedAt", "attempts"]) ||
        state.schemaVersion !== 1 || state.directory !== directory || state.receiver !== receiver || !validUuid(state.journalId) ||
        !shape(state.target, targetFields) || !validTime(state.viewRecordedAt) || !Array.isArray(state.attempts) || state.attempts.length > maxAttempts) throw bad();
    const ids = new Set(), requests = new Set(), evidence = new Set();
    let after = state.viewRecordedAt;
    for (const [index, attempt] of state.attempts.entries()) {
        if (!exact(attempt, attemptFields) || !validUuid(attempt.id) || !validUuid(attempt.requestId) ||
            ids.has(attempt.id) || requests.has(attempt.requestId) || !validTime(attempt.startedAt) || attempt.startedAt < after) throw bad();
        const proof = attempt.receipt;
        if (proof !== null && (!exact(proof, receiptFields) || !outcome(proof.outcome) || !validUuid(proof.evidenceId) ||
            evidence.has(proof.evidenceId) || !validTime(proof.recordedAt) || proof.recordedAt < attempt.startedAt)) throw bad();
        if (index < state.attempts.length - 1 && proof?.outcome !== "confirmed-not-accepted") throw bad();
        ids.add(attempt.id);
        requests.add(attempt.requestId);
        if (proof) evidence.add(proof.evidenceId);
        after = proof?.recordedAt ?? attempt.startedAt;
    }
    return state;
}

const format = Object.freeze({ filename: "validation-delivery.v1.json", owner: "agent-os-private-validation-delivery", limit: 4096, check, bad });

function selection(root, target) {
    const row = queue.read(root).tasks.find(task => task.id === target.taskId);
    const event = row?.validationEvents?.at(-1);
    return row?.status === "completed" && row.manifest.scope.kind === "project" && event?.name === names.completion &&
        event.id === target.eventId &&
        comparable(event, target, ["taskId", "projectId", "runId"]) && row.validationView?.id === target.viewId ? row.validationView : null;
}

function projection(state) {
    const { receiver, journalId, attempts } = state;
    const last = attempts.at(-1);
    const status = !last ? "prepared" : !last.receipt ? "awaiting-proof" : last.receipt.outcome === "acknowledged" ? "acknowledged" :
        attempts.length >= maxAttempts ? "exhausted" : "confirmed-not-accepted";
    return { receiver, journalId, status, attempts: structuredClone(attempts) };
}

function transaction(root, target, mutate) {
    if (!shape(target, targetFields)) throw refused();
    return projection(withPrivateSnapshot(root, format, (old, directory) => {
        // This uses the existing queue lock for the same private root. Read
        // the authoritative completion AND view again before every change.
        const view = selection(root, target);
        if (!view || (old && (!comparable(old.target, target, targetFields) || old.viewRecordedAt !== view.recordedAt))) throw refused();
        return mutate(old, directory, view);
    }));
}

function prepare(root, target) {
    return transaction(root, target, (old, directory, view) => old || { schemaVersion: 1, directory, receiver,
        journalId: randomUUID(), target: Object.fromEntries(targetFields.map(key => [key, target[key]])), viewRecordedAt: view.recordedAt, attempts: [] });
}

function inspect(root, target) {
    return transaction(root, target, old => { if (!old) throw refused(); return old; });
}

function recordAttempt(root, target, input, at = Date.now()) {
    if (!exact(input, ["journalId", "requestId", "priorCount"]) || !validUuid(input.journalId) || !validUuid(input.requestId) ||
        !Number.isInteger(input.priorCount) || input.priorCount < 0 || input.priorCount >= maxAttempts || !validTime(at)) throw refused();
    return transaction(root, target, old => {
        if (old?.journalId !== input.journalId) throw refused();
        const last = old.attempts.at(-1);
        if (last?.requestId === input.requestId && old.attempts.length === input.priorCount + 1) return old;
        if (input.priorCount !== old.attempts.length || old.attempts.some(attempt => attempt.requestId === input.requestId) ||
            (last && last.receipt?.outcome !== "confirmed-not-accepted") || at < (last?.receipt?.recordedAt ?? old.viewRecordedAt)) throw refused();
        return { ...old, attempts: [...old.attempts, { id: randomUUID(), requestId: input.requestId, startedAt: at, receipt: null }] };
    });
}

// A proof must ultimately come from a trusted, exact receiver transaction.
// A transport timeout, callback return, or caller claim is not a proof.
// Synthetic proof objects are permitted only in unmounted fixture tests.
function recordProof(root, target, input, at = Date.now()) {
    if (!exact(input, ["journalId", "attemptId", "outcome", "evidenceId"]) || !validUuid(input.journalId) || !validUuid(input.attemptId) ||
        !validUuid(input.evidenceId) || !outcome(input.outcome) || !validTime(at)) throw refused();
    return transaction(root, target, old => {
        const last = old?.attempts.at(-1);
        if (old?.journalId !== input.journalId || last?.id !== input.attemptId || at < last.startedAt) throw refused();
        if (last.receipt) {
            if (!comparable(last.receipt, input, ["outcome", "evidenceId"])) throw refused();
            return old;
        }
        if (old.attempts.some(attempt => attempt.receipt?.evidenceId === input.evidenceId)) throw refused();
        return { ...old, attempts: [...old.attempts.slice(0, -1), { ...last,
            receipt: { outcome: input.outcome, evidenceId: input.evidenceId, recordedAt: at } }] };
    });
}

module.exports = { prepare, inspect, recordAttempt, recordProof };
