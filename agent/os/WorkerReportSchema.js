"use strict";

const { id, opaqueId, object, oneOf, timestamp, scope } = require("./DomainSchemas");
const workerMetrics = object({ validationMicros: timestamp, cpuMicros: timestamp, rssBytes: { ...timestamp, minimum: 1 } });
const nullOr = value => ({ oneOf: [value, { type: "null" }] });
const steps = { type: "array", items: oneOf("validate-manifest", "finalize-task"), uniqueItems: true, maxItems: 2 };
const workerReport = object({
    schemaVersion: { const: 1 }, kind: { const: "validate-manifest" }, taskId: opaqueId, packageId: id, scope,
    status: oneOf("queued", "running", "blocked", "paused", "completed", "failed", "cancelled"), updatedAt: timestamp,
    result: nullOr(oneOf("manifest-valid", "interrupted", "worker-failed", "max-attempts")),
    phase: oneOf("waiting", "review-required", "paused", "validating", "proof-recorded", "complete", "historical-completion", "failed", "cancelled"),
    attempt: nullOr(object({
        id: opaqueId, worker: opaqueId, number: { type: "integer", minimum: 1, maximum: 4 },
        outcome: oneOf("running", "completed", "recovered", "interrupted", "worker-failed", "paused", "cancelled")
    })),
    evidence: nullOr(object({
        check: { const: "manifest-schema-and-digest" }, at: timestamp, binding: oneOf("task-and-attempt-v1", "nested-attempt"), metrics: nullOr(workerMetrics)
    })),
    completed: steps, remaining: steps,
    blocker: nullOr({ oneOf: [
        object({ reason: { const: "validation-review" }, action: { const: "approve-or-refuse-review" } }),
        object({ reason: { const: "paused-by-operator" }, action: { const: "resume-or-cancel" } })
    ] }),
    review: nullOr(object({ requestedAt: timestamp, requestedBy: { const: "local-operator" },
        reason: { const: "validation-review" }, capability: { const: "validate-manifest" },
        decision: oneOf("pending", "approved", "refused", "cancelled"), decidedAt: nullOr(timestamp),
        decidedBy: nullOr({ const: "local-operator" }) })),
    changedFiles: { type: "array", maxItems: 0 },
    nextWake: nullOr(object({ at: timestamp, taskId: opaqueId, wakeId: opaqueId,
        reason: oneOf("lease-expiry", "operator-event", "retry-or-resume", "ready-at") }))
});

workerReport.allOf = [
    { if: { properties: { status: { const: "completed" } } },
        then: { properties: { phase: oneOf("complete", "historical-completion"), remaining: { const: [] } } } },
    { if: { properties: { phase: { const: "complete" } } },
        then: { properties: { status: { const: "completed" }, result: { const: "manifest-valid" }, evidence: { type: "object" },
            attempt: { type: "object", properties: { outcome: oneOf("completed", "recovered") } },
            completed: { const: ["validate-manifest", "finalize-task"] }, nextWake: { type: "null" } } } },
    { if: { properties: { phase: { const: "historical-completion" } } },
        then: { properties: { status: { const: "completed" }, evidence: { type: "null" }, completed: { const: [] } } } },
    { if: { properties: { status: { const: "blocked" } } },
        then: { properties: { blocker: { type: "object", properties: { reason: { const: "validation-review" } } },
            phase: { const: "review-required" }, evidence: { type: "null" }, nextWake: { type: "null" } } } }
];

module.exports = { workerMetrics, workerReport };
