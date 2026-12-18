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
