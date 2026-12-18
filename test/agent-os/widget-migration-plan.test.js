"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { spawnSync } = require("node:child_process");
const { test } = require("node:test");
const { planWidgetImport } = require("../../agent/os/WidgetMigrationPlan");
const { manifestForWidget } = require("../../agent/os/WidgetImport");
const catalog = require("../../agent/os/Catalog");
const card = require("../../docs/agent-os/example-card.json");
const cli = path.resolve(__dirname, "../../bin/agent-os-catalog.js");
const meta = { actor: "fixture", correlationId: "widget-planner-fixture" };
const view = (id, fields = {}) => ({ id, title: "Schedule", section: "Daily", order: 12, text: "Private widget text fixture", ...fields });

function sample(t) {
    const area = fs.mkdtempSync(path.join(os.tmpdir(), "agent-os-widget-plan café-"));
    t.after(() => fs.rmSync(area, { recursive: true, force: true }));
    const root = path.join(area, "offline widget files"), store = path.join(area, "candidate catalog");
    fs.mkdirSync(root); fs.mkdirSync(store);
    const write = (name, raw) => fs.writeFileSync(path.join(root, name), JSON.stringify(raw));
    return { area, root, store, write };
}

test("an exact offline plan is deterministic, non-mutating and omits bodies and source details", t => {
    const { area, root, store, write } = sample(t);
    const name = "1.1.0";
    const ready = view("a-ready");
    const same = view("b-same");
    const older = view("c-occupied");
    const packageFor = (raw, version = name) => manifestForWidget(raw, raw.id, version);
    const sameManifest = packageFor(same);
    catalog.register(store, sameManifest, meta);
    catalog.setEnabled(store, sameManifest, false, meta);
    catalog.register(store, packageFor(older, "1.0.0"), meta);
    // A namesake from another scope is not an occupied system package.
    catalog.register(store, { ...card, id: packageFor(ready).id, scope: { kind: "project", id: "disposable-project" } }, meta);
    write("a-ready.json", ready);
    write("b-same.json", same);
    write("c-occupied.json", older);
    write("d-live.json", view("d-live", { source: { url: "https://fixture.invalid/source-canary?token=fictional" }, fields: [{ label: "a", path: "secretField" }] }));
    write("e-linked.json", view("e-linked", { link: "https://fixture.invalid/link-canary" }));
    write("f-mismatch.json", view("another-id"));
    write("g-large.json", { payload: "A".repeat(32 * 1024) });
    write("h-list.json", view("h-list", { display: "list" }));
    fs.writeFileSync(path.join(root, "i-damaged.json"), "{oops");
    write("manual.md", { ignored: true });
    if (process.platform !== "win32") {
        const outside = path.join(area, "unrelated-synthetic.json");
        fs.writeFileSync(outside, JSON.stringify(view("j-link")));
        fs.symlinkSync(outside, path.join(root, "j-link.json"));
    }
    const snapshot = () => fs.readdirSync(root).map((file) => [file, fs.lstatSync(path.join(root, file)).isSymbolicLink() ?
        fs.readlinkSync(path.join(root, file)) : fs.readFileSync(path.join(root, file))]);
    const prior = snapshot();
    const catalogBefore = fs.readFileSync(path.join(store, "catalog.json"));
    const output = planWidgetImport(root, store, name);
    const invoked = spawnSync(process.execPath, [cli, store, "plan-widget-import", root, "--version", name], { encoding: "utf8", env: { ...process.env, AGENT_ENV_FILE: "none" }, timeout: 5000 });
    assert.equal(invoked.status, 0, invoked.stderr);
    assert.deepEqual(JSON.parse(invoked.stdout), output);
    assert.deepEqual(snapshot(), prior);
    assert.deepEqual(fs.readFileSync(path.join(store, "catalog.json")), catalogBefore);
    assert.equal(output.version, name);
    assert.equal(output.ignoredEntries, 1);
    const rows = Object.fromEntries(output.widgets.map(widget => [widget.widgetId, widget]));
    const expected = packageFor(ready);
    assert.deepEqual(rows["a-ready"], { widgetId: ready.id, packageId: expected.id, version: name, result: "copy-eligible",
        definitionSha256: createHash("sha256").update(JSON.stringify(expected)).digest("hex") });
    assert.equal(rows["b-same"].result, "already-current");
    assert.equal(rows["b-same"].existingEnabled, false);
    assert.equal(rows["c-occupied"].result, "destination-occupied");
    assert.equal(rows["c-occupied"].existingVersion, "1.0.0");
    for (const id of ["d-live", "e-linked", "h-list"]) assert.deepEqual(rows[id], { widgetId: id, result: "keep-on-home" });
    for (const id of ["f-mismatch", "i-damaged"]) assert.deepEqual(rows[id], { widgetId: id, result: "invalid-definition" });
    assert.equal(rows["g-large"].result, "too-large");
    if (process.platform !== "win32") assert.deepEqual(rows["j-link"], { widgetId: "j-link", result: "unreadable" });
    for (const marker of ["Private widget text fixture", "https:", "source-canary", "link-canary", "secretField", "unrelated-synthetic"]) {
        assert.ok(!invoked.stdout.includes(marker));
    }
});

test("empty input stays empty, an incomplete destination or oversized directory produces no plan", t => {
    const { root, store } = sample(t);
    assert.deepEqual(planWidgetImport(root, store), { schemaVersion: 1, kind: "widget-migration-plan", version: "1.0.0", ignoredEntries: 0, widgets: [] });
    assert.deepEqual(fs.readdirSync(root), []);
    assert.deepEqual(fs.readdirSync(store), []);
    assert.throws(() => planWidgetImport(root, root), { code: "OS_WIDGET_PLAN_UNAVAILABLE" });
    assert.throws(() => planWidgetImport(root, store, "invalid"), { code: "OS_WIDGET_PLAN_VERSION" });
    const marker = path.join(store, ".restore-in-progress");
    fs.writeFileSync(marker, "fixture");
    assert.throws(() => planWidgetImport(root, store), { code: "OS_WIDGET_PLAN_UNAVAILABLE" });
    fs.unlinkSync(marker);
    for (let index = 0; index < 257; index++) fs.writeFileSync(path.join(root, `fixture${index}.skip`), "");
    assert.throws(() => planWidgetImport(root, store), { code: "OS_WIDGET_PLAN_LIMIT" });
    assert.deepEqual(fs.readdirSync(store), []);
});

const linux = { skip: process.platform !== "linux" && "Private Linux directory identities are required for the copy" };
const { read: readCatalog } = require("../../agent/os/PlatformStore");
const { acquire: lockCatalog } = require("../../agent/persistence/RunLock");
const { reviewWidgetCopy, applyWidgetCopy } = require("../../agent/os/WidgetReviewedCopy");
const fixtureCode = name => new RegExp(`OS_WIDGET_COPY_${name}:`);

function privateSample(t) {
    const f = sample(t);
    fs.chmodSync(f.root, 0o700);
    fs.chmodSync(f.store, 0o700);
    return f;
}

function invokeCopy(store, operation, source, ...args) {
    return spawnSync(process.execPath, [cli, store, operation, source, ...args], { encoding: "utf8", env: { ...process.env, AGENT_ENV_FILE: "none" }, timeout: 5000 });
}

test("reviewed CLI copies just the selected static widgets together, disabled and with exact audit rows", linux, t => {
    const f = privateSample(t);
    const first = view("alpha", { text: "Observed static text fixture A" });
    const second = view("bravo", { text: "Observed static text fixture B" });
    f.write("alpha.json", first);
    f.write("bravo.json", second);
    f.write("untouched.json", view("untouched", { source: { url: "https://fixture.invalid/do-not-use" } }));
    catalog.register(f.store, card, meta);
    const before = readCatalog(f.store);
    const files = () => fs.readdirSync(f.root).map(file => fs.readFileSync(path.join(f.root, file)));
    const inputs = files();
    const prepared = invokeCopy(f.store, "review-widget-copy", f.root, "3.1.0", "bravo", "alpha");
    assert.equal(prepared.status, 0, prepared.stderr);
    const review = JSON.parse(prepared.stdout);
    assert.deepEqual(review.widgets.map(row => row.widgetId), ["alpha", "bravo"]);
    assert.equal(review.kind, "widget-copy-review");
    assert.equal(review.activation, "disabled");
    assert.deepEqual(readCatalog(f.store), before);
    for (const raw of [first.text, second.text, "https://fixture.invalid", "untouched", "capabilities", "serviceGrant"]) assert(!prepared.stdout.includes(raw));
    for (const summary of review.widgets) {
        const digest = createHash("sha256").update(fs.readFileSync(path.join(f.root, `${summary.widgetId}.json`))).digest("hex");
        assert.equal(summary.sourceSha256, digest);
    }
    const applied = invokeCopy(f.store, "apply-widget-copy", f.root, "3.1.0", review.reviewSha256, "alpha", "bravo");
    assert.equal(applied.status, 0, applied.stderr);
    const output = JSON.parse(applied.stdout);
    assert.equal(output.activation, "disabled");
    assert.deepEqual(output.widgets, review.widgets);
    assert.deepEqual(files(), inputs);
    const after = readCatalog(f.store);
    assert.deepEqual(after.packages.slice(0, before.packages.length), before.packages);
    assert.deepEqual(after.events.slice(0, before.events.length), before.events);
    assert.deepEqual(after.packages.slice(1), [first, second].map(input => ({ active: manifestForWidget(input, input.id, "3.1.0"), enabled: false, previous: null })));
    assert.deepEqual(after.events.slice(1).map(event => ({ name: event.name, id: event.payload.packageId })), review.widgets.map(row => ({ name: "os.package.registered.v1", id: row.packageId })));
    assert.equal(after.events[1].correlationId, after.events[2].correlationId);
    const replay = invokeCopy(f.store, "apply-widget-copy", f.root, "3.1.0", review.reviewSha256, "bravo", "alpha");
    assert.equal(replay.status, 1);
    assert.match(replay.stderr, fixtureCode("OCCUPIED"));
    assert.deepEqual(readCatalog(f.store), after);
    for (const row of after.packages.slice(1)) catalog.remove(f.store, row.active, meta);
    const removed = invokeCopy(f.store, "apply-widget-copy", f.root, "3.1.0", review.reviewSha256, "alpha", "bravo");
    assert.equal(removed.status, 1);
    assert.match(removed.stderr, fixtureCode("STALE"));
});

test("changed review inputs and occupied destination reject the entire copy without writes", linux, t => {
    const f = privateSample(t);
    const ids = ["alpha", "bravo"];
    for (const id of ids) f.write(`${id}.json`, view(id));
    const version = "1.0.0";
    const { reviewSha256 } = reviewWidgetCopy(f.root, f.store, version, ids);
    const release = lockCatalog(f.store, { owner: "widget-copy-test" });
    try {
        const locked = invokeCopy(f.store, "apply-widget-copy", f.root, version, reviewSha256, ...ids);
        assert.equal(locked.status, 1);
        assert.match(locked.stderr, /RUN_LOCKED:/);
        assert.deepEqual(fs.readdirSync(f.store), ["run.lock"]);
    } finally { release(); }
    const clone = fs.mkdtempSync(path.join(f.area, "another-"));
    assert.throws(() => applyWidgetCopy(f.root, clone, version, ids, reviewSha256), { code: "OS_WIDGET_COPY_STALE" });
    assert.deepEqual(fs.readdirSync(clone), []);
    assert.throws(() => applyWidgetCopy(f.root, f.store, "1.0.1", ids, reviewSha256), { code: "OS_WIDGET_COPY_STALE" });
    assert.throws(() => applyWidgetCopy(f.root, f.store, version, [ids[0]], reviewSha256), { code: "OS_WIDGET_COPY_STALE" });
    const edit = path.join(f.root, "bravo.json");
    fs.appendFileSync(edit, "\n");
    assert.throws(() => applyWidgetCopy(f.root, f.store, version, ids, reviewSha256), { code: "OS_WIDGET_COPY_STALE" });
    assert.deepEqual(fs.readdirSync(f.store), []);
    f.write("bravo.json", view("bravo"));
    catalog.register(f.store, manifestForWidget(view("bravo"), "bravo"), meta);
    const before = fs.readFileSync(path.join(f.store, "catalog.json"));
    assert.throws(() => applyWidgetCopy(f.root, f.store, version, ids, reviewSha256), { code: "OS_WIDGET_COPY_OCCUPIED" });
    assert.deepEqual(fs.readFileSync(path.join(f.store, "catalog.json")), before);
});

test("copy excludes linked, dynamic, foreign or unexpected files and unsupported directory shapes", linux, t => {
    const f = privateSample(t);
    f.write("static.json", view("static"));
    for (const [id, fields] of [["linked", { link: "https://fixture.invalid/link" }], ["dynamic", { source: { url: "https://fixture.invalid/source" } }],
        ["unknown", { key: "fixture secret" }], ["list", { display: "list" }], ["mapped", { fields: [{ label: "a", path: "untrusted" }] }]]) {
        f.write(`${id}.json`, view(id, fields));
        assert.throws(() => reviewWidgetCopy(f.root, f.store, "1.0.0", ["static", id]), { code: "OS_WIDGET_COPY_UNSUPPORTED" });
    }
    fs.symlinkSync(path.join(f.root, "static.json"), path.join(f.root, "another.json"));
    assert.throws(() => reviewWidgetCopy(f.root, f.store, "1.0.0", ["another"]), { code: "OS_WIDGET_COPY_UNAVAILABLE" });
    const aliased = path.join(f.area, "aliased-offline");
    fs.symlinkSync(f.root, aliased);
    assert.throws(() => reviewWidgetCopy(aliased, f.store, "1.0.0", ["static"]), { code: "OS_WIDGET_COPY_UNAVAILABLE" });
    const linked = path.join(f.area, "linked-file.json");
    fs.linkSync(path.join(f.root, "static.json"), linked);
    assert.throws(() => reviewWidgetCopy(f.root, f.store, "1.0.0", ["static"]), { code: "OS_WIDGET_COPY_UNAVAILABLE" });
    fs.unlinkSync(linked);
    const nested = fs.mkdtempSync(path.join(f.root, "nested-target-"));
    assert.throws(() => reviewWidgetCopy(f.root, nested, "1.0.0", ["static"]), { code: "OS_WIDGET_COPY_UNAVAILABLE" });
    assert.throws(() => reviewWidgetCopy(f.root, f.root, "1.0.0", ["static"]), { code: "OS_WIDGET_COPY_UNAVAILABLE" });
    assert.throws(() => reviewWidgetCopy(f.root, f.store, "1.0.0", ["static", "static"]), { code: "OS_WIDGET_COPY_SELECTION" });
    assert.deepEqual(fs.readdirSync(f.store), []);
});
