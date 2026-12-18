"use strict";

const assert = require("assert/strict");
const fs = require("fs");
const path = require("path");
const os = require("os");
const { spawnSync } = require("child_process");
const { packageEventNames, serviceCheckName } = require("../../agent/os/EventCatalog");
const { validate, packageEvent } = require("../../agent/os/Contracts");
const store = require("../../agent/os/PlatformStore");
const catalog = require("../../agent/os/Catalog");
const sample = require("../../docs/agent-os/example-manifest.json");
const provider = require("../../docs/agent-os/example-service.json");
const consumer = require("../../docs/agent-os/example-service-card.json");
const meta = { actor: "test", correlationId: "fixture-1", at: 10 };
let passed = 0;
const cases = [];
const test = (name, run) => cases.push([name, run]);

function scratch(fn) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agent os café-"));
    try { fn(root); } finally { fs.rmSync(root, { recursive: true, force: true }); }
}

test("strict version and field contracts for all manifest kinds", () => {
    for (const type of ["application", "widget", "extension", "service"]) validate("manifest", { ...sample, type });
    assert.throws(() => validate("manifest", { ...sample, sdkVersion: 2 }), { code: "OS_INVALID_CONTRACT" });
    assert.throws(() => validate("manifest", { ...sample, scope: { kind: "project" } }), { code: "OS_INVALID_CONTRACT" });
    assert.throws(() => validate("manifest", { ...sample, displayName: "bad field" }), { code: "OS_INVALID_CONTRACT" });
    assert.throws(() => validate("manifest", { ...sample, capabilities: ["storage.read", "storage.read"] }), { code: "OS_INVALID_CONTRACT" });
});

test("separate versioned contracts for window, application, shortcut, workspace, grant, and lifecycle", () => {
    const v1 = { schemaVersion: 1, id: "sample" };
    const scope = { kind: "system" };
    validate("application", { ...v1, packageId: "sample", scope, name: "Sample" });
    validate("shortcut", { ...v1, targetKind: "project", targetId: "prj_1", label: "Project 1" });
    validate("workspace", { ...v1, scope, name: "Workspace" });
    validate("grant", { ...v1, packageId: "sample", scope, capability: "storage.read", decision: "deny" });
    validate("lifecycle", { ...v1, status: "installed" });
    const window = { ...v1, applicationId: "sample", workspaceId: "main", mode: "normal", z: 1 };
    validate("window", { ...window, bounds: { x: 0, y: 0, width: 20, height: 20 } });
    assert.throws(() => validate("window", { ...window, bounds: { x: 0, y: 0, width: 0, height: 20 } }), { code: "OS_INVALID_CONTRACT" });
    assert.throws(() => validate("event", { schemaVersion: 1 }), { code: "OS_INVALID_CONTRACT" });
});

test("the versioned audit family has a documented shape and rejects bad producer and consumer records", () => {
    const guidePath = path.join(__dirname, "../../docs/agent-os/event-catalog.md");
    const guide = fs.readFileSync(guidePath, "utf8");
    for (const [, target] of guide.matchAll(/\[[^\]]+\]\(([^)]+)\)/g)) assert.ok(fs.existsSync(path.resolve(path.dirname(guidePath), target)), target);
    assert.deepEqual([...guide.matchAll(/`(os\.package\.[a-z-]+\.v1)`/g)].map(match => match[1]).sort(), [...packageEventNames].sort());
    const event = packageEvent("registered", sample, meta);
    assert.deepEqual(event.payload, { packageId: sample.id, version: sample.version });
    assert.equal(event.correlationId, meta.correlationId);
    assert.throws(() => packageEvent("unknown-action", sample, meta), { code: "OS_INVALID_CONTRACT" });
    for (const invalid of [{ ...event, schemaVersion: 2 }, { ...event, correlationId: "invalid trace id" },
        { ...event, scope: { kind: "project" } }, { ...event, payload: { ...event.payload, body: "unapproved shape" } }]) {
        assert.throws(() => validate("event", invalid), { code: "OS_INVALID_CONTRACT" });
    }
});

test("documented manifest v1 examples declare only bounded data and operator lifecycle", () => scratch(root => {
    const examples = require("../../docs/agent-os/package-manifest-v1-examples.json");
    assert.deepEqual(new Set(examples.map(row => row.type)), new Set(["application", "widget", "extension", "service"]));
    for (const row of examples) {
        assert.equal(validate("manifest", row), row);
        assert.equal(catalog.register(root, row, meta), "registered");
    }
    const before = fs.readFileSync(path.join(root, "catalog.json"));
    const invalid = [
        { ...examples[0], capabilities: undefined },
        { ...examples[0], sdkVersion: 2 },
        { ...examples[0], runtime: { kind: "process", entry: "unsupported" } },
        { ...examples[0], lifecycle: { mode: "operator-managed", autoStart: true } },
        { ...examples[0], lifecycle: { ...examples[0].lifecycle, onStart: "unsupported" } },
        { ...examples[0], resources: { maxViewBytes: 8193 } },
        { ...examples[0], resources: { maxViewBytes: 3 }, view: { kind: "text-card", body: "🙂" } }
    ];
    for (const row of invalid) assert.throws(() => catalog.register(root, row, meta), { code: "OS_INVALID_CONTRACT" });
    assert.deepEqual(fs.readFileSync(path.join(root, "catalog.json")), before);
    assert.equal(validate("manifest", sample), sample, "legacy v1 manifests are still accepted");
}));

test("persistent scope, idempotence, update, rollback, removal and audited state", () => scratch(root => {
    const sibling = { ...sample, scope: { kind: "project", id: "prj-1" } };
    assert.deepEqual(catalog.list(root), []);
    assert.equal(catalog.register(root, sample, meta), "registered");
    assert.equal(catalog.register(root, { ...sample }, meta), "unchanged");
    assert.equal(catalog.register(root, sibling, meta), "registered");
    const next = { ...sample, version: "1.10.0" };
    assert.equal(catalog.register(root, next, meta), "updated");
    assert.throws(() => catalog.remove(root, sample, meta), { code: "OS_PACKAGE_CONFLICT" });
    assert.deepEqual(catalog.list(root), [next, sibling]);
    assert.deepEqual(catalog.rollback(root, next, meta), sample);
    assert.equal(catalog.remove(root, sibling, meta), true);
    assert.equal(catalog.remove(root, sibling, meta), false);
    assert.deepEqual(catalog.list(root), [sample]);
    assert.deepEqual(store.read(root).events.map(event => event.name), ["registered", "registered", "updated", "rolled-back", "removed"].map(name => `os.package.${name}.v1`));
}));

test("offline guarded removal cannot remove a reinstalled identical version or a sibling scope", () => scratch(root => {
    const { registry } = require("../../agent/os/RegistryView");
    const sibling = { ...provider, scope: { kind: "project", id: "fixture-project" } };
    const file = path.join(root, "provider.json");
    const input = manifest => fs.writeFileSync(file, JSON.stringify(manifest));
    const source = path.join(root, "catalog.json");
    const cli = path.resolve(__dirname, "../../bin/agent-os-catalog.js");
    const run = revision => spawnSync(process.execPath, [cli, root, "remove", file, "--expect-lifecycle", revision], { encoding: "utf8", timeout: 8000 });
    const current = () => registry(root, { q: provider.id, scope: "system" }).packages[0]?.lifecycleEventId;
    catalog.register(root, provider, meta);
    catalog.register(root, consumer, meta);
    catalog.register(root, sibling, meta);
    catalog.serviceAccess(root, consumer, true, meta);
    const first = current();
    const siblingId = registry(root, { q: sibling.id, scope: "project", scopeId: sibling.scope.id }).packages[0].lifecycleEventId;
    assert.notEqual(siblingId, first);
    input(provider);
    const sourceBefore = fs.readFileSync(source);
    assert.match(run(siblingId).stderr, /OS_PACKAGE_CONFLICT/);
    assert.match(run("not valid").stderr, /OS_PACKAGE_REVISION_INVALID/);
    input({ ...provider, name: "Different manifest data" });
    assert.match(run(first).stderr, /OS_PACKAGE_CONFLICT/);
    assert.deepEqual(fs.readFileSync(source), sourceBefore);
    input(provider);
    catalog.setEnabled(root, provider, false, meta);
    catalog.setEnabled(root, provider, true, meta);
    assert.match(run(first).stderr, /OS_PACKAGE_CONFLICT/);
    const next = current();
    assert.equal(JSON.parse(run(next).stdout).result, true);
    const removed = fs.readFileSync(source);
    assert.equal(JSON.parse(run(next).stdout).result, false);
    assert.deepEqual(fs.readFileSync(source), removed);
    catalog.register(root, provider, meta);
    const reinstalled = fs.readFileSync(source);
    assert.notEqual(current(), next);
    assert.match(run(next).stderr, /OS_PACKAGE_CONFLICT/);
    assert.deepEqual(fs.readFileSync(source), reinstalled);
    assert.deepEqual(catalog.list(root).find(row => row.scope.kind === "project"), sibling);
    assert.equal(catalog.status(root).find(row => row.id === consumer.id).serviceGrant, null);
    assert.equal(store.read(root).events.filter(event => event.name === "os.package.removed.v1").length, 1);
}));

test("guarded CLI state changes bind exact content, scope and revision and reconcile one transition", () => scratch(root => {
    const { registry } = require("../../agent/os/RegistryView");
    const file = path.join(root, "provider.json"), payload = path.join(root, "catalog.json");
    const save = manifest => fs.writeFileSync(file, JSON.stringify(manifest));
    const bytes = () => fs.readFileSync(payload);
    const current = (scope = "system", scopeId) => registry(root, { q: provider.id, scope, scopeId }).packages[0].lifecycleEventId;
    const cli = path.resolve(__dirname, "../../bin/agent-os-catalog.js");
    const run = (operation, revision) => spawnSync(process.execPath, [cli, root, operation, file, "--expect-lifecycle", revision], { encoding: "utf8", timeout: 8000 });
    const sibling = { ...provider, scope: { kind: "project", id: "fixture-project" } };
    for (const item of [provider, consumer, sibling]) catalog.register(root, item, meta);
    catalog.serviceAccess(root, consumer, true, meta);
    const initial = current();
    const before = bytes();
    save(provider);
    assert.match(run("disable", current("project", sibling.scope.id)).stderr, /OS_PACKAGE_CONFLICT/);
    assert.match(run("disable", initial + "\n").stderr, /OS_PACKAGE_REVISION_INVALID/);
    save({ ...provider, name: "Different content at the same version" });
    assert.match(run("disable", initial).stderr, /OS_PACKAGE_CONFLICT/);
    assert.deepEqual(bytes(), before);
    save(provider);
    assert.deepEqual(JSON.parse(run("disable", initial).stdout), { result: "disabled" });
    const afterDisable = bytes(), disabled = current();
    assert.deepEqual(JSON.parse(run("disable", initial).stdout), { result: "unchanged" });
    assert.deepEqual(bytes(), afterDisable);
    const disabledRows = store.read(root).packages;
    assert.equal(disabledRows.find(row => row.active.id === consumer.id).serviceGrant, undefined);
    assert.equal(disabledRows.find(row => row.active.scope.kind === "project").enabled, true);
    assert.match(run("enable", initial).stderr, /OS_PACKAGE_CONFLICT/);
    assert.deepEqual(JSON.parse(run("enable", disabled).stdout), { result: "enabled" });
    const afterEnable = bytes();
    assert.deepEqual(JSON.parse(run("enable", disabled).stdout), { result: "unchanged" });
    assert.deepEqual(bytes(), afterEnable);
    assert.equal(store.read(root).packages.find(row => row.active.id === consumer.id).serviceGrant, undefined);
    assert.match(run("disable", initial).stderr, /OS_PACKAGE_CONFLICT/);
    catalog.remove(root, provider, meta);
    catalog.register(root, provider, meta);
    const reinstalled = bytes();
    assert.match(run("disable", initial).stderr, /OS_PACKAGE_CONFLICT/);
    assert.match(run("enable", disabled).stderr, /OS_PACKAGE_CONFLICT/);
    assert.deepEqual(bytes(), reinstalled);
}));

test("lifecycle revision remains readable past a truncated page of decision audit", () => scratch(root => {
    const { registry } = require("../../agent/os/RegistryView");
    catalog.register(root, consumer, meta);
    const earlier = registry(root).packages[0].lifecycleEventId;
    assert.ok(earlier);
    for (let i = 0; i < 21; i++) catalog.checkService(root, consumer, meta);
    const [current] = registry(root).packages;
    assert.equal(current.history.events.length, 20);
    assert.equal(current.history.truncated, true);
    assert.ok(current.history.events.every(event => event.name === serviceCheckName));
    assert.equal(current.lifecycleEventId, earlier);
}));

test("disable, update, rollback, and enable preserve package data and audit", () => scratch(root => {
    catalog.register(root, sample, meta);
    assert.equal(catalog.setEnabled(root, sample, false, meta), "disabled");
    assert.equal(catalog.setEnabled(root, sample, false, meta), "unchanged");
    const next = { ...sample, version: "2.0.0" };
    assert.equal(catalog.register(root, next, meta), "updated");
    const [view] = catalog.status(root);
    assert.equal(view.status, "disabled");
    assert.equal(view.previousVersion, sample.version);
    assert.throws(() => catalog.setEnabled(root, sample, true, meta), { code: "OS_PACKAGE_CONFLICT" });
    catalog.rollback(root, next, meta);
    assert.equal(catalog.status(root)[0].status, "disabled");
    assert.equal(catalog.setEnabled(root, sample, true, meta), "enabled");
    assert.deepEqual(catalog.list(root), [sample]);
    assert.deepEqual(store.read(root).events.map(event => event.name), ["registered", "disabled", "updated", "rolled-back", "enabled"].map(name => `os.package.${name}.v1`));
}));

test("incompatible static updates and a rollback against different manifest data retain the installed snapshot", () => scratch(root => {
    catalog.register(root, provider, meta);
    catalog.register(root, consumer, meta);
    catalog.serviceAccess(root, consumer, true, meta);
    const file = path.join(root, "catalog.json");
    const before = fs.readFileSync(file);
    const next = { ...provider, version: "2.0.0", view: { ...provider.view, body: "The next fixture revision." } };
    for (const proposal of [
        { ...next, sdkVersion: 2 },
        { ...next, runtime: { ...next.runtime, entry: "unknown-static-entry" } },
        { ...next, capabilities: ["unavailable-capability"] },
        { ...consumer, version: "2.0.0", runtime: { ...consumer.runtime, entry: "unknown-card-entry" } }
    ]) {
        const code = proposal.sdkVersion === 2 ? "OS_INVALID_CONTRACT" : "OS_PACKAGE_INCOMPATIBLE";
        assert.throws(() => catalog.register(root, proposal, meta), { code });
        assert.deepEqual(fs.readFileSync(file), before);
    }
    // The field remains valid for legacy metadata; only replacement of a
    // working static renderer with an incompatible contract is refused.
    const metadata = { ...sample, runtime: { ...sample.runtime, entry: "unknown-static-entry" } };
    catalog.register(root, metadata, meta);
    assert.equal(catalog.register(root, { ...metadata, version: "2.0.0" }, meta), "updated");
    assert.equal(catalog.register(root, next, meta), "updated");
    const after = fs.readFileSync(file);
    assert.throws(() => catalog.rollback(root, { ...next, view: provider.view }, meta), { code: "OS_PACKAGE_CONFLICT" });
    assert.deepEqual(fs.readFileSync(file), after);
    assert.deepEqual(catalog.rollback(root, next, meta), provider);
    assert.equal(catalog.status(root).find(row => row.id === consumer.id).serviceGrant, null);
}));

test("only explicit installed consumer/service grants become durable and audited", () => scratch(root => {
    catalog.register(root, provider, meta);
    catalog.register(root, consumer, meta);
    assert.throws(() => catalog.serviceAccess(root, { ...consumer, version: "2.0.0" }, true, meta), { code: "OS_SERVICE_CONSUMER" });
    assert.equal(catalog.serviceAccess(root, consumer, true, meta), "granted");
    assert.equal(catalog.status(root).find(row => row.id === consumer.id).serviceGrant, provider.id);
    const last = store.read(root).events.at(-1);
    assert.equal(last.name, "os.package.service-granted.v1");
    assert.deepEqual(last.payload, { packageId: consumer.id, version: consumer.version, serviceId: provider.id });
    catalog.remove(root, provider, meta);
    catalog.register(root, provider, meta);
    assert.equal(catalog.status(root).find(row => row.id === consumer.id).serviceGrant, null);
}));

test("versioned capability policy requires unchanged identities from the same installed catalog snapshot", () => scratch(root => {
    const { catalog: policy, SERVICE_READ, lookup } = require("../../agent/os/CapabilityCatalog");
    const { checkCapability } = require("../../agent/os/CapabilityService");
    assert.equal(policy.schemaVersion, 1);
    assert.deepEqual(lookup(SERVICE_READ), { name: SERVICE_READ, scope: "system", risk: "low", defaultDecision: "deny",
        approval: "local-operator", effect: "read-installed-static-text" });
    const check = (name, requester, target) => checkCapability(name, requester, target).decision;
    const pair = state => [state.packages.find(row => row.active.id === consumer.id), state.packages.find(row => row.active.id === provider.id)];
    const active = () => pair(store.read(root));
    catalog.register(root, provider, meta);
    catalog.register(root, consumer, meta);
    assert.equal(check(SERVICE_READ, ...active()), "approval");
    catalog.serviceAccess(root, consumer, true, meta);
    const [app, service] = active();
    assert.ok(Object.isFrozen(lookup(SERVICE_READ)));
    for (const unknown of ["storage.read", "constructor", "__proto__", undefined]) {
        assert.equal(lookup(unknown), null);
        assert.equal(check(unknown, app, service), "deny");
    }
    assert.equal(check(SERVICE_READ, app, service), "allow");
    assert.equal(check(SERVICE_READ, structuredClone(app), service), "deny");
    assert.equal(check(SERVICE_READ, app, structuredClone(service)), "deny");
    assert.equal(check(SERVICE_READ, app, active()[1]), "deny", "even a separately read row is not from this request snapshot");
    const other = path.join(root, "other-catalog");
    catalog.register(other, provider, meta);
    assert.equal(check(SERVICE_READ, app, pair(store.read(other))[1]), "deny", "identical package data in another installed catalog is not the granted provider");
    assert.equal(check(SERVICE_READ, ...pair(store.migrate(structuredClone(store.read(root))))), "deny", "valid backup-shaped data is not an installed identity");
    assert.equal(check(SERVICE_READ, { active: { scope: { kind: "system" } } }, service), "deny");
    const [driftedConsumer, sameReadProvider] = active();
    driftedConsumer.enabled = false;
    assert.equal(check(SERVICE_READ, driftedConsumer, sameReadProvider), "deny");
    const [sameReadConsumer, driftedProvider] = active();
    driftedProvider.active.view.body = "Edited in memory";
    assert.equal(check(SERVICE_READ, sameReadConsumer, driftedProvider), "deny");
    const [driftedGrant, unchangedProvider] = active();
    driftedGrant.serviceGrant.serviceDigest = "0".repeat(64);
    assert.equal(check(SERVICE_READ, driftedGrant, unchangedProvider), "deny");

    const file = path.join(root, "catalog.json");
    const legacy = JSON.parse(fs.readFileSync(file, "utf8"));
    for (const item of legacy.packages) delete item.enabled;
    fs.writeFileSync(file, JSON.stringify(legacy));
    assert.equal(check(SERVICE_READ, ...active()), "allow", "legacy rows without enabled retain their stored policy");
    catalog.serviceAccess(root, consumer, false, meta);
    assert.equal(check(SERVICE_READ, ...active()), "approval", "a fresh read observes revocation");
}));

test("explicit capability decisions survive reload without granting authority or exposing data in the record", () => scratch(root => {
    const sibling = { ...consumer, scope: { kind: "project", id: "other" } };
    const scopeOnlyProvider = { ...provider, scope: sibling.scope };
    catalog.register(root, scopeOnlyProvider, meta);
    catalog.register(root, sibling, meta);
    catalog.register(root, consumer, meta);
    const assertCheck = (manifest, decision, reason) => {
        const check = catalog.checkService(root, manifest, meta);
        assert.deepEqual(check, { policyVersion: 1, capability: "os.service.text.read", decision, reason });
        const event = store.read(root).events.at(-1);
        assert.equal(event.name, serviceCheckName);
        assert.equal(event.correlationId, meta.correlationId);
        assert.deepEqual(event.payload, { ...check, packageId: manifest.id, version: consumer.version });
        assert.deepEqual(event.scope, manifest.scope);
        return event;
    };
    assertCheck(consumer, "deny", "service-unavailable");
    assertCheck(sibling, "deny", "unsupported-request");
    catalog.register(root, provider, meta);
    const pending = assertCheck(consumer, "approval", "exact-grant-required");
    assert.equal(catalog.status(root).find(row => row.id === consumer.id && row.scope.kind === "system").serviceGrant, null);
    for (const record of [{ ...pending, scope: sibling.scope }, { ...pending, payload: { ...pending.payload, decision: "allow" } },
        { ...pending, payload: { ...pending.payload, policyVersion: 2 } }, { ...pending, payload: { ...pending.payload, body: "private" } }]) {
        assert.throws(() => validate("event", record), { code: "OS_INVALID_CONTRACT" });
    }
    assert.throws(() => catalog.serviceAccess(root, sibling, true, meta), { code: "OS_SERVICE_CONSUMER" });
    catalog.serviceAccess(root, consumer, true, meta);
    assertCheck(consumer, "allow", "exact-grant");
    assertCheck({ ...consumer, version: "2.0.0", name: "Caller supplied" }, "deny", "manifest-mismatch");
    catalog.serviceAccess(root, consumer, false, meta);
    assertCheck(consumer, "approval", "exact-grant-required");
    catalog.setEnabled(root, consumer, false, meta);
    assertCheck(consumer, "deny", "consumer-inactive");
    const file = path.join(root, "catalog.json");
    const before = fs.readFileSync(file, "utf8");
    assert.throws(() => catalog.checkService(root, { ...consumer, id: "uninstalled" }, meta), { code: "OS_SERVICE_CONSUMER" });
    assert.throws(() => catalog.checkService(root, consumer, { actor: "invalid actor" }), { code: "OS_INVALID_CONTRACT" });
    assert.equal(fs.readFileSync(file, "utf8"), before);
    assert.ok(!before.includes("Caller supplied"));
    const cli = path.resolve(__dirname, "../../bin/agent-os-catalog.js");
    const manifest = path.resolve(__dirname, "../../docs/agent-os/example-service-card.json");
    const run = (...args) => {
        const output = spawnSync(process.execPath, [cli, root, ...args], { encoding: "utf8", timeout: 8000 });
        assert.equal(output.status, 0, output.stderr || String(output.error));
        return JSON.parse(output.stdout);
    };
    assert.equal(run("check-service", manifest).decision, "deny");
    const [entry] = run("registry", "--scope", "system", "--q", consumer.id).packages;
    assert.equal(entry.history.events[0].decision, "deny");
    assert.equal(entry.history.events[0].reason, "consumer-inactive");
}));

test("versioned import preserves old manifests, failed writes preserve original bytes", () => scratch(root => {
    const file = path.join(root, "catalog.json");
    const old = JSON.stringify({ schemaVersion: 0, manifests: [sample] });
    fs.writeFileSync(file, old);
    assert.deepEqual(catalog.list(root), [sample]);
    assert.throws(() => catalog.register(root, { ...sample, version: "2.0.0" }, {}), { code: "OS_INVALID_CONTRACT" });
    assert.equal(fs.readFileSync(file, "utf8"), old);
    catalog.register(root, sample, meta);
    const saved = fs.readFileSync(file, "utf8");
    assert.equal(JSON.parse(saved).schemaVersion, 1);
    assert.deepEqual(catalog.list(root), [sample]);
    catalog.register(root, sample, meta);
    assert.equal(fs.readFileSync(file, "utf8"), saved);
    fs.writeFileSync(file, '{"schemaVersion":9}');
    assert.throws(() => catalog.register(root, sample, meta), { code: "OS_UNSUPPORTED_CATALOG" });
    assert.equal(fs.readFileSync(file, "utf8"), '{"schemaVersion":9}');
    assert.equal(fs.existsSync(path.join(root, "run.lock")), false);
}));

test("the offline CLI reads the registered catalog across processes", () => scratch(root => {
    const cli = path.resolve(__dirname, "../../bin/agent-os-catalog.js");
    const manifest = path.resolve(__dirname, "../../docs/agent-os/example-manifest.json");
    const run = args => {
        const result = spawnSync(process.execPath, [cli, root, ...args], { encoding: "utf8", timeout: 8000 });
        assert.equal(result.status, 0, result.stderr || String(result.error));
        return JSON.parse(result.stdout);
    };
    assert.equal(run(["validate", manifest]).valid, true);
    assert.equal(run(["register", manifest]).result, "registered");
    assert.deepEqual(run(["list"]), [sample]);
    assert.equal(run(["disable", manifest]).result, "disabled");
    assert.equal(run(["status"])[0].status, "disabled");
    assert.equal(run(["enable", manifest]).result, "enabled");
}));

test("text-widget import keeps its original source and uses a stable scoped package key", () => scratch(root => {
    const cli = path.resolve(__dirname, "../../bin/agent-os-catalog.js");
    const file = path.join(root, "3-demo--widget.json");
    const body = { id: "3-demo--widget", title: "Demo", section: "Notes", order: 4, text: "A text fixture" };
    const bytes = JSON.stringify(body);
    fs.writeFileSync(file, bytes);
    const command = (...rest) => spawnSync(process.execPath, [cli, root, "import-widget", file, ...rest], { encoding: "utf8", timeout: 8000 });
    const first = command();
    assert.equal(first.status, 0, first.stderr);
    const { packageId } = JSON.parse(first.stdout);
    assert.equal(JSON.parse(command().stdout).result, "unchanged");
    assert.equal(fs.readFileSync(file, "utf8"), bytes);
    const [view] = catalog.list(root);
    assert.equal(view.id, packageId);
    assert.equal(view.type, "widget");
    assert.deepEqual(view.view, { kind: "text-widget", body: body.text, sourceId: body.id, section: "Notes", order: 4 });
    fs.writeFileSync(file, JSON.stringify({ ...body, source: { url: "https://example.invalid/widget" } }));
    const refused = command("--version", "2.0.0");
    assert.notEqual(refused.status, 0);
    assert.match(refused.stderr, /OS_WIDGET_IMPORT_UNSUPPORTED/);
    assert.deepEqual(catalog.list(root), [view]);
    fs.writeFileSync(file, JSON.stringify({ ...body, text: "An updated fixture" }));
    assert.equal(JSON.parse(command("--version", "2.0.0").stdout).result, "updated");
    assert.equal(catalog.status(root)[0].previousVersion, "1.0.0");
}));

test("offline registry lists version, status and history by exact scope across fresh processes", () => scratch(root => {
    const cli = path.resolve(__dirname, "../../bin/agent-os-catalog.js");
    const one = { ...sample, scope: { kind: "project", id: "project-one" }, name: "Reading One" };
    const two = { ...sample, scope: { kind: "project", id: "project-two" }, name: "Reading Two" };
    const system = { ...sample, scope: { kind: "system" }, name: "System Reading" };
    const run = (...args) => spawnSync(process.execPath, [cli, root, "registry", ...args], { encoding: "utf8", timeout: 8000 });
    const inspect = (...args) => {
        const result = run(...args);
        assert.equal(result.status, 0, result.stderr);
        return JSON.parse(result.stdout);
    };
    catalog.register(root, one, { ...meta, at: 11 });
    assert.throws(() => catalog.register(root, { ...one, name: "Same version collision" }, meta), { code: "OS_PACKAGE_CONFLICT" });
    assert.equal(catalog.register(root, one, meta), "unchanged");
    catalog.register(root, two, { ...meta, at: 12 });
    catalog.register(root, system, { ...meta, at: 13 });
    catalog.register(root, sample, { ...meta, at: 14 });
    const next = { ...one, version: "2.0.0" };
    catalog.register(root, next, { ...meta, at: 20 });
    catalog.setEnabled(root, next, false, { ...meta, at: 22 });
    const before = fs.readFileSync(path.join(root, "catalog.json"));
    const exact = inspect("--scope", "project", "--scope-id", "project-one", "--q", "reading one");
    assert.equal(exact.storage, "catalog.json");
    assert.equal(exact.total, 1);
    const [entry] = exact.packages;
    assert.equal(entry.version, "2.0.0");
    assert.equal(entry.previousVersion, "1.0.0");
    assert.equal(entry.status, "disabled");
    assert.deepEqual(entry.history.events.map(({ name, at }) => [name, at]), [
        ["os.package.disabled.v1", 22], ["os.package.updated.v1", 20], ["os.package.registered.v1", 11]
    ]);
    assert.equal(entry.history.truncated, false);
    assert.doesNotMatch(JSON.stringify(exact), /project-two|System Reading|capabilities|runtime|consumerDigest/);
    const list1 = inspect("--scope", "project", "--limit", "1", "--q", sample.id);
    assert.equal(list1.total, 2);
    assert.equal(list1.nextOffset, 1);
    assert.equal(list1.packages[0].scope.id, "project-one");
    const list2 = inspect("--scope", "project", "--limit", "1", "--offset", "1");
    assert.equal(list2.packages[0].scope.id, "project-two");
    assert.equal(list2.nextOffset, null);
    assert.equal(inspect("--scope", "user", "--scope-id", sample.scope.id).packages[0].name, sample.name);
    assert.deepEqual(inspect("--scope", "project", "--scope-id", "other").packages, []);
    const wrong = run("--scope", "system", "--scope-id", "project-two");
    assert.equal(wrong.status, 1);
    assert.match(wrong.stderr, /OS_REGISTRY_QUERY_INVALID/);
    assert.equal(run("--limit", "51").status, 1);
    assert.equal(run("--scope", "project", "--scope", "system").status, 1);
    assert.deepEqual(fs.readFileSync(path.join(root, "catalog.json")), before, "registry inspection does not rewrite the store");
    for (let i = 0; i < 24; i++) catalog.setEnabled(root, next, i % 2 === 0, { ...meta, at: 100 + i });
    const again = inspect("--scope", "project", "--scope-id", "project-one").packages[0];
    assert.equal(again.history.events.length, 20);
    assert.equal(again.history.truncated, true);
    assert.equal(again.history.events[0].at, 123);
    assert.equal(store.read(root).events.filter(event => event.scope.id === "project-one").length, 27, "paging the view leaves old audit events intact");
}));

for (const [name, run] of cases) {
    try {
        run();
        passed++;
        console.log(`OK ${name}`);
    } catch (error) {
        console.error(`FAIL ${name}: ${error.stack}`);
        process.exitCode = 1;
    }
}
console.log(`${passed}/${cases.length} passed`);
