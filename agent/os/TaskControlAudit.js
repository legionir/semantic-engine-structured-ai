"use strict";

const { validTime } = require("./TaskHistory");

const MAX_CONTROL_RECORDS = 8;
const reasons = Object.freeze({ pause: "operator-paused-validation", resume: "operator-resumed-validation", cancel: "operator-cancelled-validation" });
const activeStates = new Set(["queued", "running", "paused", "blocked"]);
const fields = ["action", "actor", "capability", "reason", "at", "from", "to", "attemptId"];

function shape(value, keys) {
    return value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === keys.length &&
        keys.every(key => Object.hasOwn(value, key));
}

function validTransition(entry, attempts) {
    const { action, from, to, attemptId } = entry;
    if (from === "running") {
        const ending = attempts.find(attempt => attempt.id === attemptId);
        if (!ending || ending.endedAt !== entry.at || ending.outcome !== (action === "pause" ? "paused" : "cancelled")) return false;
    } else if (attemptId !== null) return false;
    if (action === "resume") return from === "paused" && to === "queued";
    if (action === "cancel") return activeStates.has(from) && to === "cancelled";
    return (from === "running" && ["paused", "failed"].includes(to)) || (from === "queued" && to === "paused");
}

function validControlAudit(row) {
    if (!Object.hasOwn(row, "controlAudit")) return true; // Older tasks have no invented audit records.
    const audit = row.controlAudit;
    if (!shape(audit, ["schemaVersion", "dropped", "entries"]) || audit.schemaVersion !== 1 || !Number.isSafeInteger(audit.dropped) || audit.dropped < 0 ||
        !Array.isArray(audit.entries) || !audit.entries.length || audit.entries.length > MAX_CONTROL_RECORDS ||
        (audit.dropped > 0 && audit.entries.length !== MAX_CONTROL_RECORDS)) return false;
    return audit.entries.every(entry => shape(entry, fields) && typeof entry.action === "string" && Object.hasOwn(reasons, entry.action) &&
        entry.actor === "local-operator" && entry.capability === "validate-manifest" && entry.reason === reasons[entry.action] &&
        validTime(entry.at) && validTransition(entry, row.attempts));
}

// Update only inside the same private queue transaction as the transition.
// No caller-supplied identity, reason, request body or lease token is stored.
function recordControl(row, action, from, attemptId, at) {
    const audit = row.controlAudit ??= { schemaVersion: 1, dropped: 0, entries: [] };
    if (audit.entries.length === MAX_CONTROL_RECORDS) {
        audit.entries.shift();
        audit.dropped++;
    }
    audit.entries.push({ action, actor: "local-operator", capability: "validate-manifest", reason: reasons[action],
        at, from, to: row.status, attemptId });
}

module.exports = { recordControl, validControlAudit };
