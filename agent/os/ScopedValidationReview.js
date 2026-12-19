"use strict";

// The review fingerprint is a stale-state check, not a credential or user
// decision. Only a trusted operator boundary may show or confirm this review.
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { digestManifest } = require("./TaskHistory");
const { names } = require("./ValidationEvents");

const ids = ["taskId", "projectId", "runId", "sessionId", "turnId"];
const fingerprint = /^taskreview1\.[a-f0-9]{64}(?![\s\S])/;
const exact = (value, keys) => value && Object.getPrototypeOf(value) === Object.prototype && Reflect.ownKeys(value).length === keys.length &&
    keys.every(key => Object.hasOwn(Object.getOwnPropertyDescriptor(value, key) || {}, "value"));
const strings = (value, fields) => fields.every(key => typeof value[key] === "string" && value[key].length > 0 && value[key].length < 128);

function validTarget(target) { return exact(target, ids) && strings(target, ids); }
function validDecision(input) {
    return exact(input, ["target", "fingerprint", "decision"]) && validTarget(input.target) && typeof input.fingerprint === "string" &&
        fingerprint.test(input.fingerprint) && (input.decision === "approve" || input.decision === "refuse");
}

// Applies only to the opt-in linked and Session-bound validation hold.
const needsExactReview = row => Boolean(row?.review && row.runId && row.sessionRef);

function directoryStamp(root) {
    if (typeof root !== "string" || !path.isAbsolute(root) || fs.realpathSync(root) !== root) return null;
    const stat = fs.lstatSync(root, { bigint: true });
    if (!stat.isDirectory() || !stat.ino || (typeof process.getuid === "function" && (stat.uid !== BigInt(process.getuid()) || (stat.mode & 0o077n)))) return null;
    return `${stat.dev}:${stat.ino}`;
}

function pendingReview(row, target, stamp) {
    if (!stamp || !needsExactReview(row) || row.kind !== "validate-manifest" || row.status !== "blocked" || row.review.decision !== "pending" ||
        row.attempt !== 0 || row.runId !== target.runId || row.sessionRef.sessionId !== target.sessionId || row.sessionRef.turnId !== target.turnId ||
        row.manifest.scope.kind !== "project" || row.manifest.scope.id !== target.projectId || row.id !== target.taskId) return null;
    const [admission] = row.validationEvents ?? [];
    if (admission?.name !== names.admission || admission.taskId !== target.taskId || admission.runId !== target.runId || admission.projectId !== target.projectId) return null;
    const manifestDigest = digestManifest(row.manifest);
    const hash = createHash("sha256").update(JSON.stringify(["validate-manifest", stamp, admission.id, admission.correlationId,
        ...ids.map(key => target[key]), row.review.requestedAt, row.createdAt, row.updatedAt, row.readyAt, row.requestedReadyAt, row.priority,
        row.retryPolicy.maxAttempts, row.retryPolicy.baseMs, row.retryPolicy.maxMs, manifestDigest])).digest("hex");
    return { schemaVersion: 1, capability: "validate-manifest", status: "pending", fingerprint: `taskreview1.${hash}`,
        taskId: row.id, packageId: row.manifest.id, packageVersion: row.manifest.version, manifestDigest, projectId: target.projectId,
        requestedAt: row.review.requestedAt, readyAt: row.readyAt };
}

module.exports = { validTarget, validDecision, needsExactReview, directoryStamp, pendingReview };
