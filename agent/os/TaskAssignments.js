"use strict";

const { randomUUID } = require("node:crypto");
const { validTime } = require("./TaskHistory");

const idPattern = /^assignment-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}(?![\s\S])/;

// A claim creates an Assignment and an Attempt in the same queue snapshot.
// The Assignment ID is a diagnostic identity, not the live lease credential.
function recordAssignment(row, attempt) {
    if (!row.runId) return;
    row.assignmentHistory ??= { schemaVersion: 1, priorAttemptCount: attempt.number - 1, entries: [] };
    row.assignmentHistory.entries.push({ id: `assignment-${randomUUID()}`, attemptId: attempt.id,
        worker: attempt.worker, assignedAt: attempt.startedAt });
}

function validAssignments(row) {
    if (!Object.hasOwn(row, "assignmentHistory")) return true;
    const history = row.assignmentHistory;
    if (!row.runId || !history || Object.keys(history).length !== 3 || history.schemaVersion !== 1 ||
        !Number.isInteger(history.priorAttemptCount) || history.priorAttemptCount < row.priorAttemptCount ||
        !Array.isArray(history.entries) || !history.entries.length ||
        history.priorAttemptCount + history.entries.length !== row.attempt) return false;
    const ids = new Set();
    return history.entries.every((entry, index) => {
        const attempt = row.attempts[history.priorAttemptCount - row.priorAttemptCount + index];
        if (!entry || Object.keys(entry).length !== 4 || typeof entry.id !== "string" || !idPattern.test(entry.id) || ids.has(entry.id) ||
            !attempt || entry.attemptId !== attempt.id || entry.worker !== attempt.worker ||
            !validTime(entry.assignedAt) || entry.assignedAt !== attempt.startedAt) return false;
        ids.add(entry.id);
        return true;
    });
}

module.exports = { recordAssignment, validAssignments };
