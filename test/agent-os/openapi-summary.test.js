"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const parser = import("../../web/public/desktop/openapi-summary.mjs");
const encode = value => new TextEncoder().encode(JSON.stringify(value));
const info = { title: "Sample API café", version: "1.0.0" };
const spec = paths => ({ openapi: "3.1.0", info, paths });

test("saved OpenAPI inventory keeps only inline method/path labels and does not dereference anything", async () => {
    const { summarizeOpenAPI } = await parser;
    const source = { ...spec({
        "/widgets/{id}": { post: { operationId: "createWidget", description: "private fixture details", requestBody: { $ref: "https://fixture.invalid/request" } },
            get: { summary: "Read a widget", deprecated: true, security: [{ fixtureAuth: [] }] }, parameters: [], "x-local": {} },
        "/reflink": { $ref: "https://fixture.invalid/path", get: { summary: "In reference siblings" } },
        "/component": { get: { $ref: "#/components/pathItems/fixture" } },
        "/": { head: {} }, "x-meta": { history: "not displayed" }
    }), servers: [{ url: "https://fixture.invalid/api" }], components: { examples: { sample: { value: "synthetic" } } },
    webhooks: { fixture: { post: { summary: "Webhook" } } } };
    assert.deepEqual(summarizeOpenAPI(encode(source)), { openapi: "3.1.0", ...info, referenced: 2, operations: [
        { method: "HEAD", path: "/", title: "", deprecated: false },
        { method: "GET", path: "/widgets/{id}", title: "Read a widget", deprecated: true },
        { method: "POST", path: "/widgets/{id}", title: "createWidget", deprecated: false }
    ] });
    assert.deepEqual(summarizeOpenAPI(encode({ ...spec({}), openapi: "3.0.3" })).operations, []);
});

test("rejects invalid versions, paths, format, type and oversized text", async () => {
    const { summarizeOpenAPI } = await parser;
    for (const input of [{ ...spec({}), openapi: "2.0" }, { ...spec({}), info: { title: "", version: "" } }, spec(null),
        spec({ "https://fixture.invalid/items": { get: {} } }), spec({ "//fixture.invalid/x": { get: {} } }),
        spec({ "/bad\n": { get: {} } }), spec({ "/wrong?query": { get: {} } }), spec({ "/x": { get: null } })]) {
        assert.throws(() => summarizeOpenAPI(encode(input)), { code: "OPENAPI_INVALID" });
    }
    assert.throws(() => summarizeOpenAPI(Uint8Array.from([0xc0, 0x80])), { code: "OPENAPI_INVALID" });
    assert.throws(() => summarizeOpenAPI(new Uint8Array(256 * 1024 + 1)), { code: "OPENAPI_INVALID" });
});

test("operation counts, input limits and label clipping are bounded", async () => {
    const { summarizeOpenAPI } = await parser;
    const row = { get: { summary: "x".repeat(200) }, head: {}, post: {} };
    const inside = Object.fromEntries(Array.from({ length: 30 }, (_, n) => [`/sample-${n}`, row]));
    const result = summarizeOpenAPI(encode(spec(inside)));
    assert.equal(result.operations.length, 90);
    assert.equal(result.operations[0].title.length, 160);
    const outside = Object.fromEntries(Array.from({ length: 340 }, (_, n) => [`/sample-${n}`, row]));
    assert.throws(() => summarizeOpenAPI(encode(spec(outside))), { code: "OPENAPI_INVALID" });
    const beyondPaths = Object.fromEntries(Array.from({ length: 401 }, (_, n) => [`/sample-${n}`, {}]));
    assert.throws(() => summarizeOpenAPI(encode(spec(beyondPaths))), { code: "OPENAPI_INVALID" });
});
