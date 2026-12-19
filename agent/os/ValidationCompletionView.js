"use strict";

// Materializes only a verified pure validation completion in the same local
// queue transaction. This is not a generic event outbox or delivered effect.
const { createHash } = require("node:crypto");
const { names } = require("./ValidationEvents");
const { validTime } = require("./TaskHistory");

const kind = "local-validation-completion-view";
const fields = ["schemaVersion", "kind", "id", "eventId", "recordedAt"];

function finished(row) {
    if (row.status !== "completed" || !row.runId || row.manifest.scope.kind !== "project") return null;
    const event = row.validationEvents?.at(-1);
    return event?.name === names.completion ? event : null;
}

function expected(event, recordedAt) {
    const key = createHash("sha256").update(JSON.stringify([kind, event.id])).digest("hex");
    return { schemaVersion: 1, kind, id: `valview1.${key}`, eventId: event.id, recordedAt };
}

function validValidationView(row) {
    if (!Object.hasOwn(row, "validationView")) return true;
    const event = finished(row), view = row.validationView;
    if (!event || !view || Object.getPrototypeOf(view) !== Object.prototype || Object.keys(view).length !== fields.length ||
        !validTime(view.recordedAt) || view.recordedAt < event.at) return false;
    const want = expected(event, view.recordedAt);
    return fields.every(key => Object.hasOwn(view, key) && view[key] === want[key]);
}

function exactValidationView(row, { eventId, projectId, runId }, at) {
    const event = finished(row);
    if (!event || event.id !== eventId || event.projectId !== projectId || event.runId !== runId) return null;
    if (row.validationView) return { ...row.validationView };
    if (!validTime(at) || at < event.at) return null;
    row.validationView = expected(event, at);
    return { ...row.validationView };
}

module.exports = { validValidationView, exactValidationView };
