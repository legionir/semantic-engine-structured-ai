"use strict";

// Domain values only. These descriptors do not permit an operation or load an app.
const id = { type: "string", pattern: "^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$", maxLength: 100 };
const opaqueId = { type: "string", pattern: "^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$" };
const version = { type: "string", pattern: "^(0|[1-9][0-9]{0,8})\\.(0|[1-9][0-9]{0,8})\\.(0|[1-9][0-9]{0,8})$" };
const text = maxLength => ({ type: "string", minLength: 1, maxLength });
const object = (properties, required = Object.keys(properties)) => ({ type: "object", properties, required, additionalProperties: false });
const oneOf = (...values) => ({ enum: values });
const timestamp = { type: "integer", minimum: 0, maximum: Number.MAX_SAFE_INTEGER };
const scope = { oneOf: [object({ kind: oneOf("system") }), object({ kind: oneOf("user", "project"), id: opaqueId })] };
const unique = (items, maxItems) => ({ type: "array", items, maxItems, uniqueItems: true });
const lifecycleNext = Object.freeze({
    created: Object.freeze(["installed", "uninstalled"]),
    installed: Object.freeze(["running", "updating", "disabled", "uninstalled"]),
    running: Object.freeze(["suspended", "installed"]),
    suspended: Object.freeze(["running", "installed"]),
    updating: Object.freeze(["installed"]),
    disabled: Object.freeze(["installed", "uninstalled"]),
    uninstalled: Object.freeze([])
});
const status = oneOf(...Object.keys(lifecycleNext));
// Shared data-only layout vocabulary for the owner store and API contract.
const ownerDesktopBuiltIns = Object.freeze(["welcome", "console", "widgets", "notifications", "system", "terminal", "files", "package-files"]);
const runtimeEntry = { kind: oneOf("declarative"), entry: id };

const domainSchemas = {
    manifest: object({
        schemaVersion: { const: 1 }, id, name: text(120), version, type: oneOf("application", "widget", "extension", "service"), scope,
        sdkVersion: { const: 1 }, runtime: object(runtimeEntry),
        capabilities: unique(id, 32), dependencies: unique(id, 32),
        resources: object({ maxViewBytes: { type: "integer", minimum: 0, maximum: 8192 } }),
        lifecycle: object({ mode: { const: "operator-managed" }, autoStart: { const: false } }),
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
    permission: object({ schemaVersion: { const: 1 }, id, capability: id, scope }),
    runtime: object({ schemaVersion: { const: 1 }, id, packageId: id, scope, sdkVersion: { const: 1 }, ...runtimeEntry }),
    lifecycle: object({ schemaVersion: { const: 1 }, id, status }),
    lifecycleTransition: object({ schemaVersion: { const: 1 }, id, lifecycleId: id, from: status, to: status })
};

module.exports = { ownerDesktopBuiltIns, domainSchemas, lifecycleNext, id, opaqueId, version, object, oneOf, timestamp, scope };
