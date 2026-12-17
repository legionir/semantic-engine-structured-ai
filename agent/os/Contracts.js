"use strict";

const Ajv = require("ajv");
const { randomUUID } = require("crypto");

const { domainSchemas, lifecycleNext, id, opaqueId, version, object, oneOf, timestamp, scope } = require("./DomainSchemas");

const { packageEventNames, serviceCheckName } = require("./EventCatalog");
const { catalog: capabilityCatalog, SERVICE_READ, serviceDecisions } = require("./CapabilityCatalog");
const decisionFields = {
    policyVersion: { const: capabilityCatalog.schemaVersion }, capability: { const: SERVICE_READ }
};
const decisionPayload = {
    oneOf: Object.entries(serviceDecisions).map(([decision, reasons]) => object({
        packageId: id, version, ...decisionFields, decision: { const: decision }, reason: oneOf(...reasons)
    }))
};
const eventPayload = object({ packageId: id, version, serviceId: id }, ["packageId", "version"]);

const workerMetrics = object({ validationMicros: timestamp, cpuMicros: timestamp, rssBytes: { ...timestamp, minimum: 1 } });
const schemas = {
    ...domainSchemas,
    workerRequest: object({
        schemaVersion: { const: 1 }, taskId: opaqueId, attemptId: opaqueId, worker: opaqueId,
        attempt: { type: "integer", minimum: 1, maximum: 4 }, kind: { const: "validate-manifest" }, manifest: { type: "object" }
    }),
    workerMetrics,
    workerReply: object({
        schemaVersion: { const: 1 }, taskId: opaqueId, attemptId: opaqueId, worker: opaqueId,
        attempt: { type: "integer", minimum: 1, maximum: 4 }, valid: { type: "boolean" }, digest: { type: "string", pattern: "^[a-f0-9]{64}$" }, metrics: workerMetrics
    }, ["schemaVersion", "taskId", "attemptId", "worker", "attempt", "valid", "digest"]),
    event: object({
        schemaVersion: { const: 1 }, id: opaqueId, name: oneOf(...packageEventNames),
        at: timestamp, correlationId: opaqueId, actor: opaqueId, scope, payload: { type: "object" }
    })
};
schemas.event.if = { properties: { name: { const: serviceCheckName } } };
schemas.event.then = {
    properties: { payload: decisionPayload },
    if: { properties: { payload: { type: "object", properties: { decision: oneOf("allow", "approval") } } } },
    then: { properties: { scope: object({ kind: { const: "system" } }) } }
};
schemas.event.else = { properties: { payload: eventPayload } };
const validator = new Ajv({ strict: true, ownProperties: true });
const checks = new Map(Object.entries(schemas).map(([key, schema]) => [key, validator.compile(schema)]));

class ContractError extends Error {
    constructor(code, message, details) {
        super(message);
        this.name = "ContractError";
        this.code = code;
        if (details) this.details = details;
    }
}

function validate(kind, value) {
    const check = checks.get(kind);
    if (!check) throw new ContractError("OS_UNKNOWN_CONTRACT", "Unknown OS contract.");
    if (!check(value)) {
        const first = check.errors[0];
        const path = first.instancePath || "/";
        throw new ContractError("OS_INVALID_CONTRACT", `Invalid ${kind} at ${path}: ${first.keyword}.`,
            { kind, path, rule: first.keyword });
    }
    if (kind === "manifest" && value.resources && typeof value.view?.body === "string" &&
        Buffer.byteLength(value.view.body, "utf8") > value.resources.maxViewBytes) {
        throw new ContractError("OS_INVALID_CONTRACT", "Invalid manifest at /view/body: declared-view-budget.",
            { kind, path: "/view/body", rule: "declared-view-budget" });
    }
    return value;
}

// Compare a proposed state change with a snapshot. This does not start,
// stop, grant, install, save or dispatch anything.
function transitionLifecycle(snapshot, transition) {
    validate("lifecycle", snapshot);
    validate("lifecycleTransition", transition);
    const reject = (code, path, rule, message) => {
        throw new ContractError(code, message, { kind: "lifecycleTransition", path, rule });
    };
    if (transition.lifecycleId !== snapshot.id) reject("OS_LIFECYCLE_TARGET", "/lifecycleId", "same-identity", "Lifecycle target does not match the snapshot.");
    if (transition.from !== snapshot.status) reject("OS_LIFECYCLE_STALE", "/from", "expected-status", "Lifecycle status does not match the snapshot.");
    if (!lifecycleNext[snapshot.status].includes(transition.to)) reject("OS_LIFECYCLE_TRANSITION", "/to", "allowed-transition", "Lifecycle transition is not allowed.");
    return { schemaVersion: 1, id: snapshot.id, status: transition.to };
}

function packageEvent(name, manifest, { actor, correlationId, serviceId, check, at = Date.now() }) {
    return validate("event", {
        schemaVersion: 1, id: randomUUID(), name: `os.package.${name}.v1`, at, correlationId, actor,
        scope: manifest.scope, payload: { ...(check ?? {}), packageId: manifest.id, version: manifest.version, ...(serviceId ? { serviceId } : {}) }
    });
}

module.exports = { ContractError, validate, packageEvent, transitionLifecycle };
