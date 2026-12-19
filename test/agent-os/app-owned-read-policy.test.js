"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const { test } = require("node:test");
const repo = process.argv[2] ? fs.realpathSync(process.argv[2]) : path.resolve(__dirname, "../..");
const { APP_OWNED_READ, decideAppOwnedRead } = require(path.join(repo, "agent/os/AppOwnedReadPolicy"));
const { lookup, SERVICE_READ } = require(path.join(repo, "agent/os/CapabilityCatalog"));
const request = Object.freeze({ capability: APP_OWNED_READ, item: "notice.txt" });
const revision = Object.freeze({ catalogId: "catalog-alpha", installationId: "install-alpha", projectId: "project-alpha",
    lifecycleId: "event-1", manifestDigest: "a".repeat(64) });
const rootBinding = Object.freeze({ rootId: "app-data-alpha", rootGeneration: "root-generation-1" });
const facts = () => ({
    principal: { ...revision, ...rootBinding, launchId: "launch-alpha", active: true },
    installation: { ...revision, declaredCapability: APP_OWNED_READ, enabled: true },
    root: { catalogId: revision.catalogId, installationId: revision.installationId, projectId: revision.projectId, ...rootBinding, kind: "app-private" },
    storedDecision: { ...revision, ...rootBinding, launchId: "launch-alpha", capability: APP_OWNED_READ, state: "allow" }
});

const denied = (input, context) => assert.equal(decideAppOwnedRead(input, context).decision, "deny");

test("unmounted pure decision model allows the exact synthetic read but does not add a shipped App capability", () => {
    assert.equal(lookup(APP_OWNED_READ), null);
    assert.equal(lookup(SERVICE_READ).name, SERVICE_READ);
    const context = facts();
    const before = structuredClone(context);
    const result = decideAppOwnedRead(request, context);
    assert.deepEqual(result, { policyVersion: 1, capability: APP_OWNED_READ, decision: "allow", reason: "exact-read-only-match" });
    assert.deepEqual(decideAppOwnedRead(request, context), result);
    assert.deepEqual(context, before);
    assert.deepEqual(decideAppOwnedRead(request, {...context, storedDecision: {...context.storedDecision, state: "pending"}}),
        {policyVersion: 1, capability: APP_OWNED_READ, decision: "approval-required", reason: "exact-review-pending"});
    denied(request, {...context, storedDecision: null});
    denied(request, {...context, storedDecision: {...context.storedDecision, state: "revoked"}});
});

test("scope, copied instance, lifecycle and replaced slot never reuse a launch decision", () => {
    for (const [field, value] of [["catalogId", "catalog-copy"], ["projectId", "project-sibling"],
        ["installationId", "install-sibling"], ["lifecycleId", "event-2"], ["manifestDigest", "b".repeat(64)]]) {
        const context = facts();
        context.installation[field] = value;
        context.storedDecision[field] = value;
        if (Object.hasOwn(context.root, field)) context.root[field] = value;
        denied(request, context);
    }
    const moved = facts();
    moved.root.rootGeneration = "root-generation-2";
    moved.storedDecision.rootGeneration = "root-generation-2";
    denied(request, moved);
    const disabled = facts();
    disabled.installation.enabled = false;
    denied(request, disabled);
    const closed = facts();
    closed.principal.active = false;
    denied(request, closed);
    const other = facts();
    other.principal.launchId = "new-launch";
    denied(request, other);
    const unowned = facts();
    unowned.root.kind = "project-files";
    denied(request, unowned);
});

test("caller fields cannot supply authority and the decision does not echo a requested item or identity", () => {
    const context = facts();
    for (const capability of ["os.storage.app.write", "os.storage.app.delete", "os.storage.project.read", "os.network", "os.process", SERVICE_READ]) {
        denied({ ...request, capability }, context);
    }
    denied({ ...request, projectId: "project-sibling" }, context);
    denied({ ...request, rootId: context.root.rootId }, context);
    denied({ ...request, item: "folder/notice.txt" }, context);
    denied({ ...request, item: "" }, context);
    denied({ ...request, authorization: context.storedDecision }, undefined);
    denied(request, { ...context, operatorAdmin: true });
    denied(request, { ...context, installation: {...context.installation, declaredCapability: SERVICE_READ} });
    const inspected = JSON.stringify(decideAppOwnedRead(request, context));
    for (const value of [request.item, revision.projectId, revision.catalogId, rootBinding.rootId, "launch-alpha"]) assert.ok(!inspected.includes(value));
});
