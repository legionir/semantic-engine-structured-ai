"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { test } = require("node:test");
const catalog = require("../../agent/os/Catalog");
const store = require("../../agent/os/PlatformStore");
const { registry } = require("../../agent/os/RegistryView");
const original = require("../../docs/agent-os/example-service.json");
const consumer = require("../../docs/agent-os/example-service-card.json");
const newer = { ...original, version: "2.0.0", view: { ...original.view, body: "Newer synthetic text" } };
const sibling = { ...original, scope: { kind: "project", id: "fixture-second-scope" } };
const meta = { actor: "fixture", correlationId: "guarded-update-test" };
const cli = path.resolve(__dirname, "../../bin/agent-os-catalog.js");

function fixture(t) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agent-os-guarded-update café-"));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const file = path.join(root, "input.json");
    const bytes = () => fs.readFileSync(path.join(root, "catalog.json"));
    const revision = (scope = "system", scopeId) => registry(root, { q: original.id, scope, scopeId }).packages[0]?.lifecycleEventId;
    const local = (op, input, expected, flag = "--expect-lifecycle") => {
        fs.writeFileSync(file, JSON.stringify(input));
        const guard = expected === undefined ? [] : [flag, expected];
        const result = spawnSync(process.execPath, [cli, root, op, file, ...guard], { encoding: "utf8", timeout: 8000, windowsHide: true });
        assert.ifError(result.error);
        assert.equal(result.signal, null);
        return result;
    };
    const refused = result => {
        assert.equal(result.status, 1, result.stdout);
        assert.equal(result.stdout, "");
        assert.match(result.stderr, /^OS_PACKAGE_CONFLICT:/);
    };
    const completed = result => { assert.equal(result.status, 0, result.stderr); return JSON.parse(result.stdout).result; };
    return { root, bytes, revision, local, refused, completed };
}

test("guarded upgrade verifies the exact lifecycle and only reconciles its still-installed manifest", t => {
    const f = fixture(t);
    for (const row of [original, consumer, sibling]) catalog.register(f.root, row, meta);
    catalog.serviceAccess(f.root, consumer, true, meta);
    const selected = f.revision(), foreign = f.revision("project", sibling.scope.id);
    const before = f.bytes();
    f.refused(f.local("register", newer, foreign));
    assert.deepEqual(f.bytes(), before);
    assert.equal(f.completed(f.local("register", newer, selected)), "updated");
    const changed = f.bytes();
    assert.equal(f.completed(f.local("register", newer, selected)), "unchanged");
    assert.deepEqual(f.bytes(), changed);
    f.refused(f.local("register", { ...newer, name: "Different fixture" }, selected));
    assert.deepEqual(f.bytes(), changed);
    const updated = store.read(f.root);
    assert.deepEqual(updated.packages.find(row => row.active.id === original.id && row.active.scope.kind === "system"),
        { active: newer, previous: original, enabled: true });
    assert.equal(updated.packages.find(row => row.active.id === consumer.id).serviceGrant, undefined);
    assert.deepEqual(updated.packages.find(row => row.active.scope.kind === "project").active, sibling);
    catalog.remove(f.root, newer, meta);
    catalog.register(f.root, original, meta);
    const reinstalled = f.bytes();
    f.refused(f.local("register", newer, selected));
    assert.deepEqual(f.bytes(), reinstalled);
});

test("guarded rollback refuses a later identical reinstall and a second unprovable attempt", t => {
    const f = fixture(t);
    catalog.register(f.root, original, meta);
    catalog.register(f.root, newer, meta);
    const old = f.revision();
    catalog.remove(f.root, newer, meta);
    catalog.register(f.root, original, meta);
    catalog.register(f.root, newer, meta);
    const current = f.revision();
    assert.notEqual(current, old);
    const before = f.bytes();
    f.refused(f.local("rollback", newer, old));
    f.refused(f.local("rollback", { ...newer, name: "Different new fixture" }, current));
    assert.deepEqual(f.bytes(), before);
    assert.deepEqual(f.completed(f.local("rollback", newer, current)), original);
    const rolled = f.bytes();
    f.refused(f.local("rollback", newer, current));
    assert.deepEqual(f.bytes(), rolled);
    assert.deepEqual(store.read(f.root).packages[0].active, original);
});

test("reviewed rollback binds the exact prior static definition and private catalog without changing a refusal", t => {
    const f = fixture(t);
    for (const manifest of [original, newer, consumer]) catalog.register(f.root, manifest, meta);
    catalog.serviceAccess(f.root, consumer, true, meta);
    const existing = f.bytes();
    const review = f.local("preview-rollback", newer);
    assert.equal(review.status, 0, review.stderr);
    const selected = JSON.parse(review.stdout);
    assert.deepEqual(Object.keys(selected).sort(), ["lifecycleEventId", "packageId", "previous", "reviewSha256", "schemaVersion", "scope", "status", "version"]);
    assert.deepEqual({ ...selected.previous, definitionSha256: null }, { version: original.version, name: original.name, renderer: "text-service", definitionSha256: null });
    assert.match(selected.previous.definitionSha256, /^[a-f0-9]{64}$/);
    assert.match(selected.reviewSha256, /^[a-f0-9]{64}$/);
    assert.equal(selected.lifecycleEventId, f.revision());
    assert.doesNotMatch(review.stdout, /serviceGrant|consumerDigest|Newer synthetic text/);
    assert.deepEqual(f.bytes(), existing);

    const copy = path.join(f.root, "other-installation");
    fs.mkdirSync(copy);
    fs.writeFileSync(path.join(copy, "catalog.json"), existing);
    assert.throws(() => catalog.rollback(copy, newer, meta, { expectedReview: selected.reviewSha256 }), { code: "OS_PACKAGE_CONFLICT" });
    assert.deepEqual(fs.readFileSync(path.join(copy, "catalog.json")), existing);
    const checked = store.read(f.root);
    const current = checked.packages.find(row => row.active.id === newer.id);
    current.previous.name = "Different retained fixture name";
    fs.writeFileSync(path.join(f.root, "catalog.json"), JSON.stringify(checked));
    const changed = f.bytes();
    f.refused(f.local("rollback", newer, selected.reviewSha256, "--expect-review"));
    assert.deepEqual(f.bytes(), changed);
    const next = JSON.parse(f.local("preview-rollback", newer).stdout);
    assert.notEqual(next.reviewSha256, selected.reviewSha256);
    assert.notEqual(next.previous.definitionSha256, selected.previous.definitionSha256);
    assert.equal(next.lifecycleEventId, selected.lifecycleEventId);
    const prior = { ...original, name: "Different retained fixture name" };
    assert.deepEqual(f.completed(f.local("rollback", newer, next.reviewSha256, "--expect-review")), prior);
    const finished = f.bytes(), state = store.read(f.root);
    f.refused(f.local("rollback", newer, next.reviewSha256, "--expect-review"));
    assert.deepEqual(f.bytes(), finished);
    assert.equal(state.events.at(-1).name, "os.package.rolled-back.v1");
    assert.equal(state.packages.find(row => row.active.id === consumer.id).serviceGrant, undefined);
});

test("reviewed rollback does not change disabled status and refuses a changed lifecycle", t => {
    const f = fixture(t);
    catalog.register(f.root, original, meta);
    catalog.register(f.root, newer, meta);
    const active = catalog.previewRollback(f.root, newer);
    catalog.setEnabled(f.root, newer, false, meta);
    const disabled = f.bytes();
    assert.throws(() => catalog.rollback(f.root, newer, meta, { expectedReview: active.reviewSha256 }), { code: "OS_PACKAGE_CONFLICT" });
    assert.deepEqual(f.bytes(), disabled);
    const fresh = catalog.previewRollback(f.root, newer);
    assert.equal(fresh.status, "disabled");
    assert.deepEqual(catalog.rollback(f.root, newer, meta, { expectedReview: fresh.reviewSha256 }), original);
    assert.deepEqual(catalog.status(f.root).map(({ version, status }) => [version, status]), [[original.version, "disabled"]]);
});

test("guarded update cannot create a package or treat an old catalog without an event as reviewed", t => {
    const f = fixture(t);
    f.refused(f.local("register", newer, "fixture-nonexistent-event"));
    assert.equal(fs.existsSync(path.join(f.root, "catalog.json")), false);
    const oldState = Buffer.from(JSON.stringify({ schemaVersion: 0, manifests: [original] }));
    fs.writeFileSync(path.join(f.root, "catalog.json"), oldState);
    f.refused(f.local("register", newer, "fixture-no-migrated-event"));
    assert.deepEqual(f.bytes(), oldState);
    assert.equal(catalog.register(f.root, newer, meta), "updated", "legacy version-only operation remains explicit and compatible");
});
