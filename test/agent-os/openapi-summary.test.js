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


test("operation details project only supported inline parameters and response codes", async () => {
    const { summarizeOpenAPI } = await parser;
    const input = spec({ "/items/{id}": {
        parameters: [{ in: "path", name: "id", required: true }, { in: "query", name: "format", required: false, example: "test secret" },
            { $ref: "https://fixture.invalid/parameter" }],
        get: { parameters: [{ in: "query", name: "format", required: true, schema: { default: "private default" } },
            { in: "header", name: "X-Sample" }, { in: "other", name: "not a location" }, { in: "query", name: "hidden\nlabel" }],
        responses: { 200: { description: "withheld output", content: { "text/plain": { example: "fixture value" } } },
            "2XX": { $ref: "https://fixture.invalid/success" }, default: { description: "Fallback" }, "200\n": {}, "6XX": {}, "x-note": {} },
        servers: [{ url: "https://fixture.invalid/server" }], security: [{ fixture: [] }] },
        head: { parameters: [{ in: "query", name: "format", required: false }], responses: { 204: {} } }
    } });
    const [get, head] = summarizeOpenAPI(encode(input)).operations;
    assert.deepEqual(get.details, { parameters: [{ in: "path", name: "id", required: true }, { in: "query", name: "format", required: true },
        { in: "header", name: "X-Sample", required: false }], responses: [{ code: "200", referenced: false }, { code: "2XX", referenced: true },
        { code: "default", referenced: false }], limited: true });
    assert.equal(head.details.parameters.find(item => item.name === "format").required, false);
    assert.deepEqual(head.details.responses, [{ code: "204", referenced: false }]);
    assert.doesNotMatch(JSON.stringify([get, head]), /fixture\.invalid|private default|test secret|withheld output|fixture value|not a location/);
});

test("inline operation details are bounded independently of the relative path list", async () => {
    const { summarizeOpenAPI } = await parser;
    const many = spec({ "/range": { get: { parameters: Array.from({ length: 70 }, (_, i) => ({ in: "query", name: `p${i}` })),
        responses: Object.fromEntries(Array.from({ length: 31 }, (_, i) => [200 + i, {}])) } } });
    const [operation] = summarizeOpenAPI(encode(many)).operations;
    assert.equal(operation.details.parameters.length, 20);
    assert.equal(operation.details.responses.length, 20);
    assert.equal(operation.details.limited, true);
});
