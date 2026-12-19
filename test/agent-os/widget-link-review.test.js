"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const path = require("node:path");
const repo = process.argv[2] || path.resolve(__dirname, "../..");
const { prepareWidgetLink, compareWidgetLinkFixture } = require(path.join(repo, "agent/os/WidgetLinkReview"));
const { extract } = require(path.join(repo, "agent/dashboard/WidgetSource"));
const { validate } = require(path.join(repo, "agent/dashboard/WidgetStore"));
const { manifestForWidget } = require(path.join(repo, "agent/os/WidgetImport"));
const scope = Object.freeze({ storeId: "fixture-store", sourceGeneration: "fixture-generation", catalogId: "fixture-catalog",
    destinationId: "widget-destination-1", widgetId: "fixture-dynamic" });
const definition = Object.freeze({ id: scope.widgetId, title: "Private title fixture", text: "Private note fixture",
    source: { url: "https://synthetic.invalid/private-source-path", refresh: 180 },
    fields: [{ label: "Private field fixture", path: "fixtureOnly", format: "number" }, { label: "Count", path: "count" }] });
const error = { code: "OS_WIDGET_LINK_REVIEW", message: "The private linked widget candidate could not be verified. Home was not changed." };

test("the disabled candidate references one exact source and copies no source or display text", () => {
    const prepared = prepareWidgetLink(scope, definition);
    assert.deepEqual(Object.keys(prepared), ["schemaVersion", "kind", "state", "scopeDigest", "definitionDigest", "display", "fieldCount", "rowLimit"]);
    assert.equal(prepared.state, "disabled");
    assert.doesNotMatch(JSON.stringify(prepared), /Private|https|synthetic|source-path|fixtureOnly|"Count"|refresh|credential/);
    assert.deepEqual(prepareWidgetLink(scope, definition), prepared);
    assert.throws(() => manifestForWidget(definition, definition.id), { code: "OS_WIDGET_IMPORT_UNSUPPORTED" });
    for (const key of Object.keys(scope)) {
        const changed = { ...scope, [key]: "different" };
        assert.throws(() => compareWidgetLinkFixture(prepared, changed, definition, { ok: true, values: [1, 2] }), error);
    }
    for (const source of [{ ...definition.source, refresh: 181 }, { ...definition.source, url: "https://synthetic.invalid/other-path" }]) {
        assert.throws(() => compareWidgetLinkFixture(prepared, scope, { ...definition, source }, { ok: true, values: [1, 2] }), error);
    }
    assert.throws(() => compareWidgetLinkFixture({ ...prepared, state: "enabled" }, scope, definition, {}), error);
});

test("no import or review treats URL query values, headers, links or new authorities as portable", () => {
    for (const bad of [{ ...definition, link: "https://synthetic.invalid/link" }, { ...definition, signed: true },
        { ...definition, source: { url: "https://synthetic.invalid/private?cred=fixture" } },
        { ...definition, source: { url: "https://synthetic.invalid/private#fixture" } },
        { ...definition, source: { url: "https://fictional:synthetic@synthetic.invalid/" } },
        { ...definition, source: { url: "http://synthetic.invalid/" } },
        { ...definition, source: { ...definition.source, headers: { authorization: "fictional" } } },
        { ...definition, fields: [{ ...definition.fields[0], sourceOverride: "fictional" }] }]) {
        assert.throws(() => prepareWidgetLink(scope, bad), error);
    }
});

test("bounded synthetic happy-path values match existing Home block and list extraction", () => {
    const one = { fixtureOnly: true, count: 0 }, two = { fixtureOnly: null, count: "two" };
    const block = extract(validate(definition, scope.widgetId), one);
    const ready = prepareWidgetLink(scope, definition);
    assert.deepEqual(compareWidgetLinkFixture(ready, scope, definition, { ok: true, ...block }), { outcome: "fixture-only", display: "block", values: [true, 0] });
    const listDefinition = { ...definition, display: "list", items: "fixtures", limit: 2 };
    const list = prepareWidgetLink(scope, listDefinition);
    const view = extract(validate(listDefinition, scope.widgetId), { fixtures: [one, two, { missing: true }] });
    const result = compareWidgetLinkFixture(list, scope, listDefinition, { ok: true, ...view });
    assert.deepEqual(result, { outcome: "fixture-only", display: "list", rows: [[true, 0], [null, "two"]], total: 3 });
    view.rows[0][1] = 7;
    assert.equal(result.rows[0][1], 0);
});

test("failed or uncertain proof withholds private details and never infers an equivalent live source", () => {
    const ready = prepareWidgetLink(scope, definition);
    assert.deepEqual(compareWidgetLinkFixture(ready, scope, definition, { ok: false, error: "Private source error fixture" }), { outcome: "unavailable" });
    assert.deepEqual(compareWidgetLinkFixture(ready, scope, definition, { ok: true, stale: true, values: [1, 2] }), { outcome: "stale-withheld" });
    for (const bad of [{ values: [0] }, { values: [0, NaN] }, { values: [{ raw: "fixture" }, 0] }, { values: [0, "x".repeat(501)] },
        { values: [0, 1], credential: "synthetic" }, { values: [0, 1], url: "https://synthetic.invalid" }]) {
        assert.throws(() => compareWidgetLinkFixture(ready, scope, definition, { ok: true, ...bad }), error);
    }
});
