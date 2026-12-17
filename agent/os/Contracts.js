"use strict";

const Ajv = require("ajv");
const { randomUUID } = require("crypto");

const id = { type: "string", pattern: "^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$", maxLength: 100 };
const opaqueId = { type: "string", pattern: "^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$" };
const version = { type: "string", pattern: "^(0|[1-9][0-9]{0,8})\\.(0|[1-9][0-9]{0,8})\\.(0|[1-9][0-9]{0,8})$" };
const text = maxLength => ({ type: "string", minLength: 1, maxLength });
const object = (properties, required = Object.keys(properties)) => ({ type: "object", properties, required, additionalProperties: false });
const oneOf = (...values) => ({ enum: values });
const timestamp = { type: "integer", minimum: 0, maximum: Number.MAX_SAFE_INTEGER };
const scope = { oneOf: [object({ kind: oneOf("system") }), object({ kind: oneOf("user", "project"), id: opaqueId })] };
const unique = (items, maxItems) => ({ type: "array", items, maxItems, uniqueItems: true });
const workerMetrics = object({ validationMicros: timestamp, cpuMicros: timestamp, rssBytes: { ...timestamp, minimum: 1 } });

const schemas = {
    manifest: object({
        schemaVersion: { const: 1 }, id, name: text(120), version, type: oneOf("application", "widget", "extension", "service"), scope,
        sdkVersion: { const: 1 }, runtime: object({ kind: oneOf("declarative"), entry: id }),
        capabilities: unique(id, 32), dependencies: unique(id, 32),
        view: { oneOf: [
            object({ kind: { const: "text-card" }, body: text(1200) }),
            object({ kind: { const: "text-service" }, body: text(1200) }),
            object({ kind: { const: "text-widget" }, body: text(2000), section: text(40),
                sourceId: { type: "string", pattern: "^[a-z0-9][a-z0-9-]{0,39}$" }, order: { type: "integer" } }),
            object({ kind: { const: "service-card" }, serviceId: id })
        ] }
    }, ["schemaVersion", "id", "name", "version", "type", "scope", "sdkVersion", "runtime", "capabilities", "dependencies"]),
    application: object({ schemaVersion: { const: 1 }, id, packageId: id, scope, name: text(120) }),
    shortcut: object({ schemaVersion: { const: 1 }, id, targetKind: oneOf("application", "project", "resource"), targetId: opaqueId, label: text(120) }),
    workspace: object({ schemaVersion: { const: 1 }, id, scope, name: text(120) }),
    window: object({
        schemaVersion: { const: 1 }, id, applicationId: id, workspaceId: id, mode: oneOf("normal", "minimized", "maximized"),
        bounds: object({ x: timestamp, y: timestamp, width: { ...timestamp, minimum: 1 }, height: { ...timestamp, minimum: 1 } }), z: timestamp
    }),
    grant: object({ schemaVersion: { const: 1 }, id, packageId: id, scope, capability: id, decision: oneOf("allow", "deny", "approval") }),
    lifecycle: object({ schemaVersion: { const: 1 }, id, status: oneOf("created", "installed", "running", "suspended", "updating", "disabled", "uninstalled") }),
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
        schemaVersion: { const: 1 }, id: opaqueId, name: oneOf("os.package.registered.v1", "os.package.removed.v1", "os.package.updated.v1", "os.package.rolled-back.v1", "os.package.enabled.v1", "os.package.disabled.v1", "os.package.service-granted.v1", "os.package.service-revoked.v1"),
        at: timestamp, correlationId: opaqueId, actor: opaqueId, scope, payload: object({ packageId: id, version, serviceId: id }, ["packageId", "version"])
    })
};
const validator = new Ajv({ strict: true, ownProperties: true });
const checks = new Map(Object.entries(schemas).map(([key, schema]) => [key, validator.compile(schema)]));

class ContractError extends Error {
    constructor(code, message) {
        super(message);
        this.name = "ContractError";
        this.code = code;
    }
}

function validate(kind, value) {
    const check = checks.get(kind);
    if (!check) throw new ContractError("OS_UNKNOWN_CONTRACT", "Unknown OS contract.");
    if (!check(value)) {
        const first = check.errors[0];
        throw new ContractError("OS_INVALID_CONTRACT", `Invalid ${kind} at ${first.instancePath || "/"}: ${first.keyword}.`);
    }
    return value;
}

function packageEvent(name, manifest, { actor, correlationId, serviceId, at = Date.now() }) {
    return validate("event", {
        schemaVersion: 1, id: randomUUID(), name: `os.package.${name}.v1`, at, correlationId, actor,
        scope: manifest.scope, payload: { packageId: manifest.id, version: manifest.version, ...(serviceId ? { serviceId } : {}) }
    });
}

module.exports = { ContractError, validate, packageEvent };
