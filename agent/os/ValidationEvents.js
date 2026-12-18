"use strict";

const { createHash } = require("node:crypto");

const names = Object.freeze({
    admission: "os.validation.task-admitted.v1",
    proof: "os.validation.attempt-checkpointed.v1",
    completion: "os.validation.task-verified.v1"
});

function event(row, name, at, attemptId = null) {
    const key = createHash("sha256").update(JSON.stringify([name, row.id, attemptId])).digest("hex");
    return { schemaVersion: 1, id: `valevt1.${key}`, name, at, projectId: row.manifest.scope.id, runId: row.runId,
        correlationId: row.requestId, taskId: row.id, attemptId };
}

function eventsFor(row) {
    const entries = [event(row, names.admission, row.createdAt)];
    for (const attempt of row.attempts) {
        if (attempt.checkpoint) entries.push(event(row, names.proof, attempt.checkpoint.at, attempt.id));
    }
    if (row.status === "completed") {
        const attempt = row.attempts.at(-1);
        if (!attempt?.checkpoint) return null;
        entries.push(event(row, names.completion, attempt.endedAt, attempt.id));
    }
    return entries;
}

function match(event, expected) {
    return event && typeof event === "object" && !Array.isArray(event) && Object.keys(event).length === Object.keys(expected).length &&
        Object.keys(expected).every(key => Object.hasOwn(event, key) && event[key] === expected[key]);
}

function validEvents(row) {
    if (!Object.hasOwn(row, "validationEvents")) return true;
    if (!row.runId || !Array.isArray(row.validationEvents) || row.validationEvents.length > row.attempts.length + 2) return false;
    const expected = eventsFor(row);
    return expected !== null && expected.length === row.validationEvents.length &&
        row.validationEvents.every((event, index) => match(event, expected[index]));
}

// Called only within the TaskStore write that records the state or accepted
// proof. Do not create history for older or ordinary unlinked tasks.
function updateEvents(row) {
    if (Object.hasOwn(row, "validationEvents")) row.validationEvents = eventsFor(row);
}

module.exports = { names, updateEvents, validEvents };
