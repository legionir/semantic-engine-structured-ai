"use strict";

const assert = require("node:assert/strict");
const { validate, transitionLifecycle } = require("../../agent/os/Contracts");
const example = require("../../docs/agent-os/example-manifest.json");

const base = { schemaVersion: 1, id: "sample.instance" };
const scope = { kind: "system" };
const capability = "storage.read";
const target = "sample.package";
const rows = {
    manifest: example,
    application: { ...base, packageId: target, scope, name: "Instance" },
    shortcut: { ...base, id: "shortcut.instance", targetKind: "application", targetId: base.id, label: "Different identity" },
    workspace: { ...base, scope, name: "Workspace" },
    window: { ...base, applicationId: "sample.app", workspaceId: "sample.workspace", mode: "normal", z: 0,
        bounds: { x: 0, y: 0, width: 320, height: 240 } },
    permission: { ...base, scope, capability },
    grant: { ...base, packageId: target, scope, capability, decision: "approval" },
    runtime: { ...base, packageId: target, scope, sdkVersion: 1, kind: "declarative", entry: "reading-list" },
    lifecycle: { ...base, status: "installed" },
    lifecycleTransition: { ...base, id: "sample.transition-1", lifecycleId: base.id, from: "installed", to: "running" }
};

const allowed = {
    created: ["installed", "uninstalled"],
    installed: ["running", "updating", "disabled", "uninstalled"],
    running: ["suspended", "installed"],
    suspended: ["running", "installed"],
    updating: ["installed"],
    disabled: ["installed", "uninstalled"],
    uninstalled: []
};

const unexpected = { marker: "not part of a domain record" };

for (const [kind, row] of Object.entries(rows)) {
    assert.equal(validate(kind, Object.freeze(row)), row, `${kind} keeps its stable identity without mutation`);
    assert.throws(() => validate(kind, { ...row, schemaVersion: 2 }), {
        code: "OS_INVALID_CONTRACT", details: { kind, path: "/schemaVersion", rule: "const" }
    });
    assert.throws(() => validate(kind, { ...row, id: "Bad id" }), { code: "OS_INVALID_CONTRACT" });
    assert.throws(() => validate(kind, { ...row, unexpected }), error => {
        assert.equal(error.code, "OS_INVALID_CONTRACT");
        assert.deepEqual(error.details, { kind, path: "/", rule: "additionalProperties" });
        assert.doesNotMatch(error.message, /unexpected|domain record/);
        return true;
    });
}
assert.throws(() => validate("no-such-contract", {}), { code: "OS_UNKNOWN_CONTRACT" });
for (const kind of ["manifest", "application", "workspace", "permission", "grant", "runtime"]) {
    for (const claim of [{ kind: "system" }, { kind: "user", id: "fixture-operator" }, { kind: "project", id: "project-1" }]) {
        assert.deepEqual(validate(kind, { ...rows[kind], scope: claim }).scope, claim);
    }
    for (const bad of [{ kind: "system", id: "ambiguous" }, { kind: "user" }, { kind: "world", id: "unknown" }]) {
        assert.throws(() => validate(kind, { ...rows[kind], scope: bad }), { code: "OS_INVALID_CONTRACT" });
    }
}
for (const type of ["application", "widget", "extension", "service"]) validate("manifest", { ...example, type });
assert.throws(() => validate("manifest", { ...example, type: "script" }), { code: "OS_INVALID_CONTRACT" });
assert.notEqual(rows.application.id, rows.shortcut.id);
assert.equal(rows.shortcut.targetId, rows.application.id);
for (const targetKind of ["application", "project", "resource"]) validate("shortcut", { ...rows.shortcut, targetKind });
assert.throws(() => validate("shortcut", { ...rows.shortcut, targetKind: "command" }), { code: "OS_INVALID_CONTRACT" });
assert.throws(() => validate("window", { ...rows.window, bounds: { ...rows.window.bounds, width: 0 } }), { code: "OS_INVALID_CONTRACT" });
assert.throws(() => validate("runtime", { ...rows.runtime, entry: "nested/entry.js" }), { code: "OS_INVALID_CONTRACT" });
assert.throws(() => validate("runtime", { ...rows.runtime, kind: "process" }), { code: "OS_INVALID_CONTRACT" });
assert.throws(() => validate("grant", { ...rows.grant, decision: "autogrant" }), { code: "OS_INVALID_CONTRACT" });

let pairs = 0;
for (const [from, next] of Object.entries(allowed)) {
    const snapshot = Object.freeze({ ...rows.lifecycle, status: from });
    for (const to of Object.keys(allowed)) {
        pairs++;
        const step = Object.freeze({ ...rows.lifecycleTransition, from, to });
        if (next.includes(to)) {
            assert.deepEqual(transitionLifecycle(snapshot, step), { ...snapshot, status: to });
            assert.equal(snapshot.status, from);
        } else assert.throws(() => transitionLifecycle(snapshot, step), {
            code: "OS_LIFECYCLE_TRANSITION", details: { kind: "lifecycleTransition", path: "/to", rule: "allowed-transition" }
        });
    }
}
assert.throws(() => transitionLifecycle(rows.lifecycle, { ...rows.lifecycleTransition, lifecycleId: "different" }), {
    code: "OS_LIFECYCLE_TARGET", details: { kind: "lifecycleTransition", path: "/lifecycleId", rule: "same-identity" }
});
assert.throws(() => transitionLifecycle(rows.lifecycle, { ...rows.lifecycleTransition, from: "created" }), {
    code: "OS_LIFECYCLE_STALE", details: { kind: "lifecycleTransition", path: "/from", rule: "expected-status" }
});
assert.throws(() => transitionLifecycle(rows.lifecycle, { ...rows.lifecycleTransition, to: "crashed" }), { code: "OS_INVALID_CONTRACT" });
console.log("Agent OS v1 domain schemas, structured errors, scoped identities and all 49 lifecycle pairs passed.");
console.log(`${pairs}/${Object.keys(allowed).length ** 2} passed`);
