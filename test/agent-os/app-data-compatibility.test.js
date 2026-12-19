"use strict";

const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { test } = require("node:test");
const path = require("node:path");
const repo = process.argv[2] || path.resolve(__dirname, "../..");
const { encodeAppDataLayout, reviewAppDataTransition } = require(path.join(repo, "agent/os/AppDataCompatibility"));
const hash = data => createHash("sha256").update(data).digest("hex");
const scope = Object.freeze({ catalogId: "fixture-catalog", projectId: "fixture-project", installationId: "fixture-install", packageId: "fixture.app" });
const first = Object.freeze({ label: "fixture-note.txt", required: true, maxBytes: 128 });
const second = Object.freeze({ label: "fixture-draft.txt", required: false, maxBytes: 32 });
const invalid = { code: "OS_APP_DATA_LAYOUT", message: "The exact private App data layout could not be verified." };

function same() {
    const layout = encodeAppDataLayout({ schemaVersion: 1, dataVersion: 1, entries: [first, second] });
    const current = { ...scope, version: "1.0.0", lifecycleId: "fixture-first-event", manifestDigest: "1".repeat(64), schemaDigest: hash(layout) };
    const target = { ...current, version: "2.0.0", lifecycleId: "fixture-next-event", manifestDigest: "2".repeat(64) };
    const inventory = [{ label: first.label, bytes: 4, sha256: hash("abcd") }];
    const root = { ...scope, lifecycleId: current.lifecycleId, rootId: "fixture-root", rootGeneration: "fixture-gen-1", state: "stopped-and-held",
        inventorySha256: hash(JSON.stringify(inventory.map(row => [row.label, row.bytes, row.sha256]))) };
    return { direction: "update", current, target, retained: null, root, layout, targetLayout: Buffer.from(layout), inventory };
}

test("layout wire is deterministic, bounded, leaf-only and excludes names reserved by Windows", () => {
    const valid = { schemaVersion: 1, dataVersion: 1, entries: [first, second] };
    assert.deepEqual(encodeAppDataLayout(valid), encodeAppDataLayout({ ...valid, entries: [second, first] }));
    for (const leaf of ["../item", "main/item", "fixture-name\n", "nul", "com1.txt", "con.txt", "lpt9.data", "a:b.txt"]) {
        assert.throws(() => encodeAppDataLayout({ ...valid, entries: [{ ...first, label: leaf }] }), invalid);
    }
    for (const bad of [{ dataVersion: 0 }, { schemaVersion: 2 }, { entries: [first, first] }, { entries: [{ ...first, mode: "write" }] },
        { entries: [{ ...first, maxBytes: 65537 }] }, { entries: [{ ...first, required: "true" }] },
        { entries: Array.from({ length: 9 }, (_, i) => ({ ...first, label: `fixture${i}`, maxBytes: 65536 })) }]) {
        assert.throws(() => encodeAppDataLayout({ ...valid, ...bad }), invalid);
    }
});

test("exact same schema can be retained only as a new private activation review", () => {
    const input = same(), before = structuredClone(input);
    const result = reviewAppDataTransition(input);
    assert.equal(result.outcome, "retain-reviewed-layout");
    assert.equal(result.newLaunchAndReviewRequired, true);
    assert.match(result.reviewSha256, /^[a-f0-9]{64}$/);
    assert.equal(result.from, "1.0.0");
    assert.equal(result.to, "2.0.0");
    assert.doesNotMatch(JSON.stringify(result), /fixture|label|grant|token|path|manifest/);
    assert.deepEqual(structuredClone(input), before);
    const changed = { ...input, root: { ...input.root, rootGeneration: "fixture-next-root" } };
    assert.notEqual(reviewAppDataTransition(changed).reviewSha256, result.reviewSha256);
    input.inventory[0].sha256 = hash("dcba");
    assert.throws(() => reviewAppDataTransition(input), invalid, "same label and length are not the same reviewed contents");
});

test("schema changes require explicit migration even if labels match, and rollback binds the checked prior revision", () => {
    const input = same();
    const revised = encodeAppDataLayout({ schemaVersion: 1, dataVersion: 2, entries: [first, second] });
    const update = { ...input, targetLayout: revised, target: { ...input.target, schemaDigest: hash(revised) } };
    assert.equal(reviewAppDataTransition(update).outcome, "requires-explicit-migration");
    const rollback = value => ({ ...value, direction: "rollback", current: value.target, target: value.current, retained: { ...value.current },
        root: { ...value.root, lifecycleId: value.target.lifecycleId }, layout: value.targetLayout, targetLayout: value.layout });
    const undo = rollback(input);
    assert.equal(reviewAppDataTransition(undo).outcome, "retain-reviewed-layout");
    assert.notEqual(reviewAppDataTransition(undo).reviewSha256, reviewAppDataTransition(input).reviewSha256);
    assert.equal(reviewAppDataTransition(rollback(update)).outcome, "requires-explicit-migration");
    assert.throws(() => reviewAppDataTransition({ ...input, target: { ...input.target, version: "0.9.0" } }), invalid);
    assert.throws(() => reviewAppDataTransition({ ...input, direction: "rollback", retained: input.target }), invalid);
    assert.throws(() => reviewAppDataTransition({ ...undo, retained: { ...undo.retained, lifecycleId: "fixture-other" } }), invalid);
    assert.throws(() => reviewAppDataTransition({ ...undo, retained: null }), invalid);
    assert.throws(() => reviewAppDataTransition({ ...input, retained: { ...input.target } }), invalid);
});

test("mismatched install, unverified hold, malformed persisted layout or inventory never advises a transition", () => {
    const f = same();
    const duplicate = Buffer.from(f.layout.toString().replace('"schemaVersion":1', '"schemaVersion":1,"schemaVersion":1'));
    for (const bad of [null, { ...f, migrator: "fixture.not-code" }, { ...f, direction: "import" }, { ...f, target: { ...f.target, projectId: "other" } },
        { ...f, target: { ...f.target, manifestDigest: f.current.manifestDigest } }, { ...f, root: { ...f.root, lifecycleId: "other" } },
        { ...f, root: { ...f.root, installationId: "other" } }, { ...f, root: { ...f.root, state: "running" } },
        { ...f, layout: duplicate, current: { ...f.current, schemaDigest: hash(duplicate) } }, { ...f, targetLayout: Buffer.from("{}\n") },
        { ...f, inventory: [] }, { ...f, inventory: [{ ...f.inventory[0], label: "not-in-the-schema" }] },
        { ...f, inventory: [{ ...f.inventory[0], contents: "must remain private" }] }, { ...f, inventory: [{ ...f.inventory[0], bytes: 129 }] },
        { ...f, inventory: [f.inventory[0], f.inventory[0]] }]) assert.throws(() => reviewAppDataTransition(bad), invalid);
});
