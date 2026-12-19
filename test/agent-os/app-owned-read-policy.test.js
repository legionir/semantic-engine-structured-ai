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

const { createAppReadBroker } = require(path.join(repo, "agent/os/AppReadBroker"));
function deferred() {
    let resolve;
    const promise = new Promise(done => { resolve = done; });
    return { promise, resolve };
}

function brokerFixture(onRead, onAudit) {
    const launch = Symbol("test-only verified transport");
    const controller = new AbortController();
    const resolved = { facts: facts(), signal: controller.signal, reader: Symbol("test-only held root") };
    const events = [];
    let reads = 0;
    const broker = createAppReadBroker({ current: context => context === launch ? resolved : undefined,
        readOwn: (reader, item, signal) => {
            reads++;
            assert.equal(reader, resolved.reader);
            assert.equal(item, request.item);
            assert.equal(signal, controller.signal);
            return onRead ? onRead() : { outcome: "read", bytes: Buffer.from("synthetic own data") };
        }, audit: event => { events.push(event); return onAudit ? onAudit(event) : true; } });
    return { read: (input = request, context = launch) => broker.read(input, context),
        stageReply: (input = request, context = launch) => broker.stageReply(input, context),
        takeReply: (ticket, context = launch) => broker.takeReply(ticket, context),
        resolved, controller, events, reads: () => reads };
}

test("broker reads only the issued context after an audit, distinguishes authorized absence and records a pending decision", async () => {
    const fixture = brokerFixture();
    assert.deepEqual(await fixture.read(request, { principal: facts().principal }), { outcome: "denied" });
    assert.equal(fixture.reads(), 0);
    fixture.resolved.facts.storedDecision.state = "pending";
    assert.deepEqual(await fixture.read(), { outcome: "approval-required" });
    assert.equal(fixture.reads(), 0);
    fixture.resolved.facts.storedDecision.state = "allow";
    assert.deepEqual(await fixture.read(), { outcome: "read", bytes: Buffer.from("synthetic own data") });
    assert.equal(fixture.reads(), 1);
    assert.deepEqual(fixture.events.map(row => [row.phase, row.outcome]), [["admission", "denied"], ["admission", "approval-required"],
        ["admission", "allow"], ["release-check", "read"]]);
    for (const value of [request.item, revision.projectId, revision.catalogId, "synthetic own data"]) assert.ok(!JSON.stringify(fixture.events).includes(value));
    const missing = brokerFixture(() => ({ outcome: "missing" }));
    assert.deepEqual(await missing.read(), { outcome: "missing" });
    const oversized = brokerFixture(() => ({ outcome: "read", bytes: Buffer.alloc(64 * 1024 + 1) }));
    assert.deepEqual(await oversized.read(), { outcome: "denied" });
});

test("broker withholds bytes or absence when either required audit write fails", async () => {
    const noAdmission = brokerFixture(null, () => false);
    assert.deepEqual(await noAdmission.read(), { outcome: "denied" });
    assert.equal(noAdmission.reads(), 0);
    const noRelease = brokerFixture(() => ({ outcome: "missing" }), event => event.phase === "admission");
    assert.deepEqual(await noRelease.read(), { outcome: "denied" });
    assert.equal(noRelease.reads(), 1);
});

test("revocation during an in-flight read or root replacement during final audit withholds prepared bytes", async () => {
    const reading = deferred(), answer = deferred();
    const fixture = brokerFixture(() => { reading.resolve(); return answer.promise; });
    const inflight = fixture.read();
    await reading.promise;
    fixture.controller.abort();
    answer.resolve({ outcome: "read", bytes: Buffer.from("must stay private") });
    assert.deepEqual(await inflight, { outcome: "denied" });
    assert.deepEqual(await fixture.read(), { outcome: "denied" });

    const audited = deferred(), confirmed = deferred();
    const rotating = brokerFixture(null, event => {
        if (event.phase !== "release-check") return true;
        audited.resolve();
        return confirmed.promise;
    });
    const stale = rotating.read();
    await audited.promise;
    // In-place renewal by the trusted test adapter cannot mutate the
    // old pending snapshot into a new launch or root handle.
    rotating.resolved.reader = Symbol("different held root");
    rotating.resolved.facts.principal.rootGeneration = "root-generation-2";
    rotating.resolved.facts.root.rootGeneration = "root-generation-2";
    rotating.resolved.facts.storedDecision.rootGeneration = "root-generation-2";
    confirmed.resolve(true);
    assert.deepEqual(await stale, { outcome: "denied" });
    assert.deepEqual(rotating.events.map(row => row.outcome), ["allow", "read", "withheld"]);
});

test("prepared App bytes are opaque and consumed once only by the matching context", async () => {
    const data = Buffer.from("synthetic own data");
    const fixture = brokerFixture(() => ({ outcome: "read", bytes: data }));
    const held = await fixture.stageReply();
    assert.equal(held.outcome, "prepared");
    assert.deepEqual(Object.keys(held), ["outcome", "ticket"]);
    assert.deepEqual(Object.keys(held.ticket), []);
    data.fill(0);
    assert.deepEqual(fixture.takeReply(held.ticket, Symbol("wrong context")), { outcome: "denied" });
    assert.deepEqual(fixture.takeReply({}), { outcome: "denied" });
    assert.deepEqual(fixture.takeReply(structuredClone(held.ticket)), { outcome: "denied" });
    assert.deepEqual(fixture.takeReply(held.ticket), { outcome: "read", bytes: Buffer.from("synthetic own data") });
    assert.deepEqual(fixture.takeReply(held.ticket), { outcome: "denied" });
    assert.deepEqual(fixture.events.map(row => row.outcome), ["allow", "read"], "preparation audit is not receipt evidence");
});

test("an App reply staged before revocation, root rotation or grant withdrawal never yields bytes or absence", async () => {
    for (const mutate of [
        fixture => fixture.controller.abort(),
        fixture => { fixture.resolved.reader = Symbol("new reader, same label"); },
        fixture => { fixture.resolved.facts.storedDecision.state = "revoked"; }
    ]) {
        for (const outcome of [{ outcome: "read", bytes: Buffer.from("fixture bytes") }, { outcome: "missing" }]) {
            const fixture = brokerFixture(() => outcome);
            const held = await fixture.stageReply();
            assert.equal(held.outcome, "prepared");
            mutate(fixture);
            assert.deepEqual(fixture.takeReply(held.ticket), { outcome: "denied" });
        }
    }
});

test("bounded mailbox accounts for in-flight reads, releases a consumed slot and expires unclaimed replies", async () => {
    const gate = deferred();
    const fixture = brokerFixture(() => gate.promise);
    const entered = Array.from({ length: 8 }, () => fixture.stageReply());
    assert.deepEqual(await fixture.stageReply(), { outcome: "denied" });
    gate.resolve({ outcome: "missing" });
    const pending = await Promise.all(entered);
    assert.equal(fixture.reads(), 8);
    assert.ok(pending.every(reply => reply.outcome === "prepared"));
    assert.deepEqual(await fixture.stageReply(), { outcome: "denied" });
    assert.deepEqual(fixture.takeReply(pending[0].ticket), { outcome: "missing" });
    assert.equal((await fixture.stageReply()).outcome, "prepared");
    await new Promise(resolve => setTimeout(resolve, 1050));
    assert.deepEqual(fixture.takeReply(pending[1].ticket), { outcome: "denied" });
    assert.equal((await fixture.stageReply()).outcome, "prepared");
    fixture.controller.abort();
});

const { launchArguments, readInLinuxSandbox } = require(path.join(repo, "agent/os/AppReadSandbox"));

test("Linux reader launch has only the two read-only descriptor mounts and the fixed capability", async () => {
    const args = launchArguments(request.item);
    assert.deepEqual(args.slice(-3), ["--", "/reader", request.item]);
    assert.deepEqual(args.flatMap((value, index) => value === "--ro-bind-fd" ? [args.slice(index + 1, index + 3)] : []),
        [["3", "/owned"], ["4", "/reader"]]);
    for (const required of ["--unshare-user", "--disable-userns", "--unshare-pid", "--unshare-net", "--cap-drop", "--die-with-parent", "--clearenv"]) {
        assert.ok(args.includes(required));
    }
    for (const refused of ["--bind", "--share-net", "/usr", "/home", "/project", "/bin/sh"]) assert.ok(!args.includes(refused));
    for (const label of ["--ro-bind", "/absolute.txt", "subdir/file.txt", "../file.txt", request.item + "\n"]) {
        assert.throws(() => launchArguments(label));
    }
    const gone = new AbortController();
    gone.abort();
    assert.deepEqual(await readInLinuxSandbox(3, 4, request.item, gone.signal), { outcome: "denied" });
    assert.deepEqual(await readInLinuxSandbox(-1, -1, request.item, new AbortController().signal), { outcome: "denied" });
});

const { createAppReadSdk } = require(path.join(repo, "agent/os/AppReadSdk"));
const demo = { schemaVersion: 1, id: "fixture.private-read", name: "Private read fixture", version: "1.0.0", type: "application",
    scope: { kind: "project", id: revision.projectId }, sdkVersion: 1, runtime: { kind: "declarative", entry: "text-card" },
    view: { kind: "text-card", body: "Preview a synthetic own item." }, capabilities: [APP_OWNED_READ], dependencies: [] };

test("the private SDK exposes only one declared read and the same broker still owns its decision", async () => {
    const fixture = brokerFixture();
    let submitted;
    const sdk = createAppReadSdk(demo, request => { submitted = request; return fixture.read(request); });
    assert.deepEqual(Object.keys(sdk), ["sdkVersion", "storage"]);
    assert.deepEqual(Object.keys(sdk.storage), ["app"]);
    assert.deepEqual(Object.keys(sdk.storage.app), ["read"]);
    assert.ok(Object.isFrozen(sdk.storage.app));
    assert.deepEqual(await sdk.storage.app.read("invalid/app.txt"), { outcome: "denied" });
    assert.equal(submitted, undefined);
    fixture.resolved.facts.storedDecision.state = "pending";
    assert.deepEqual(await sdk.storage.app.read(request.item), { outcome: "approval-required" });
    assert.deepEqual(submitted, request);
    assert.equal(fixture.reads(), 0);
    fixture.resolved.facts.storedDecision.state = "allow";
    assert.deepEqual(await sdk.storage.app.read(request.item), { outcome: "read", bytes: Buffer.from("synthetic own data") });
    fixture.controller.abort();
    assert.deepEqual(await sdk.storage.app.read(request.item), { outcome: "denied" });
});

test("the private SDK refuses unsupported declarations and malformed adapter replies", async () => {
    for (const invalid of [{ ...demo, sdkVersion: 2 }, { ...demo, capabilities: [] }, { ...demo, capabilities: [APP_OWNED_READ, "os.network"] },
        { ...demo, dependencies: ["fixture.extra"] }, { ...demo, scope: { kind: "system" } }]) {
        assert.throws(() => createAppReadSdk(invalid, () => ({ outcome: "missing" })));
    }
    for (const bad of [{ outcome: "denied", path: "/synthetic/private" }, { outcome: "read", bytes: Buffer.alloc(65_537) },
        { outcome: "read", bytes: "nonbinary" }, { outcome: "unknown" }]) {
        const sdk = createAppReadSdk(demo, () => Promise.resolve(bad));
        assert.deepEqual(await sdk.storage.app.read(request.item), { outcome: "denied" });
    }
    const source = new Uint8Array([42]);
    const sdk = createAppReadSdk(demo, async () => ({ outcome: "read", bytes: source }));
    const read = await sdk.storage.app.read(request.item);
    source[0] = 9;
    assert.deepEqual(read, { outcome: "read", bytes: Buffer.from([42]) });
});

const { openReviewedAppReader, usableImage } = require(path.join(repo, "agent/os/ReviewedAppReadImage"));
test("installed reader preparation requires immutable root-owned single-link executable metadata and a reviewed SHA", () => {
    const example = { isFile: () => true, uid: 0n, nlink: 1n, mode: 0o555n, size: 651_212n };
    assert.equal(usableImage(example), true);
    for (const invalid of [{ ...example, uid: 1000n }, { ...example, nlink: 2n }, { ...example, mode: 0o755n },
        { ...example, mode: 0o4555n }, { ...example, mode: 0o444n }, { ...example, size: 0n }, { ...example, isFile: () => false }]) {
        assert.equal(usableImage(invalid), false);
    }
    for (const noReview of [undefined, "unreviewed-image", "a".repeat(64) + "\n"]) {
        assert.throws(() => openReviewedAppReader(noReview), { message: "The fixed reviewed App reader image was not available. Nothing was launched." });
    }
});
