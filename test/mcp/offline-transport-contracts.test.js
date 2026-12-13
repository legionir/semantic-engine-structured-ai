"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { checkPostUrl } = require("../../agent/mcp/transports/SseTransport");
const { toolResultText, unpackToolResult } = require("../../agent/mcp/protocol");
const compatibility = require("../../agent/providers/RequestCompatibility");

test("A04: an SSE route stays within the configured origin", () => {
    const stream = new URL("https://mcp.example.test/sse");
    assert.equal(checkPostUrl(stream, new URL("/messages", stream)), null);
    assert.notEqual(checkPostUrl(stream, new URL("https://other.example.test/messages")), null);
    assert.notEqual(checkPostUrl(stream, new URL("http://mcp.example.test/messages")), null);
});

test("A54: a token ceiling is renamed without changing its value, or the request fails", () => {
    const provider = { name: "offline", baseUrl: "https://model.example.test" };
    const request = { model: "fixture", max_tokens: 50 };
    const rename = { status: 400, message: "Unsupported max_tokens; use max_completion_tokens instead" };
    assert.equal(compatibility.retryWire(provider, request, rename, 0).kind, "rename_max_tokens");
    const renamed = compatibility.applyLearnedWire(provider, request);
    assert.equal(renamed.max_completion_tokens, 50);
    assert.equal(renamed.max_tokens, undefined);
    const unsupported = { status: 400, message: "Unsupported parameter max_completion_tokens" };
    assert.equal(compatibility.retryWire(provider, renamed, unsupported, 1), null);
    assert.equal(compatibility.applyLearnedWire(provider, request).max_completion_tokens, 50);
});

test("A88: normalized tool results distinguish empty text from missing text", () => {
    const normalized = text => unpackToolResult({ content: [{ type: "text", text }] });
    assert.equal(toolResultText(normalized("example text")), "example text");
    assert.equal(toolResultText(normalized("")), "");
    assert.equal(toolResultText({ content: [] }), null);
    assert.equal(toolResultText({ structuredContent: { text: "structured" } }), "structured");
});

test("A52: JSONC preserves punctuation and escaped newlines inside strings", () => {
    const { parseText } = require("../../agent/mcp/McpConfigImport");
    const description = 'example, ] and , }\n"quoted" /* literal */';
    const source = `{ /* comment */ "description": ${JSON.stringify(description)}, "items": [1,], }`;
    assert.deepEqual(parseText(source), { description, items: [1] });
    assert.throws(() => parseText('{"items":[,]}'), /not valid JSON/);
});

test("A17: Responses streams require a terminal event", async () => {
    const { OpenAIResponsesProvider } = require("../../agent/providers/OpenAIResponsesProvider");
    const provider = new OpenAIResponsesProvider({ model: "fixture" });
    const delta = { type: "response.output_text.delta", delta: "hello" };
    const responseOf = events => ({ body: (async function* () {
        for (const event of events) yield `data: ${JSON.stringify(event)}\n\n`;
    })() });
    await assert.rejects(provider.readStream(responseOf([delta]), { model: "fixture" }, () => {}), { code: "incomplete_stream" });
    const final = { type: "response.completed", response: { status: "completed", output: [
        { type: "message", content: [{ type: "output_text", text: "hello" }] }
    ] } };
    const answer = await provider.readStream(responseOf([delta, final]), { model: "fixture" }, () => {});
    assert.equal(answer.choices[0].message.content, "hello");
});
