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

test("A04: project-only definitions require a matching explicit project", () => {
    const { serverVisibleTo } = require("../../agent/mcp/McpTrustPolicy");
    const definition = { scope: "project", projects: ["fixture-a"] };
    assert.equal(serverVisibleTo(definition, null), false);
    assert.equal(serverVisibleTo(definition, "fixture-b"), false);
    assert.equal(serverVisibleTo(definition, "fixture-a"), true);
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

test("A03: a built server retains its pin, root and network setting after reload", t => {
    const fs = require("node:fs");
    const os = require("node:os");
    const path = require("node:path");
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "mcp-built-contract-")));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const loader = require("../../agent/mcp/McpConfigLoader");
    const validator = require("../../agent/mcp/McpConfigValidator");
    const { mismatch } = require("../../agent/mcp/ServerIntegrity");
    const builder = require("../../agent/mcp/McpServerBuilder");
    const openapi = builder.fromOpenApi({ openapi: "3.0.0", servers: [{ url: "https://fixture.example.test" }], paths: {
        "/status": { get: { operationId: "readStatus", summary: "Read fixture status" } }
    } });
    assert.deepEqual(openapi.operations.map(operation => operation.name), ["readStatus"]);
    const built = builder.scaffold({ workspaceRoot: root, name: "fixture", openapi });
    const definition = { ...builder.definitionFor({ ...built, name: "fixture" }), network: true };
    const normalized = validator.normalizeOne("fixture", definition, root);
    const file = loader.persist(root, normalized);
    const stored = loader.readJsonFile(file).mcpServers.fixture;
    const context = { source: "workspace", origin: file, workspaceRoot: root };
    const loaded = validator.normalize("fixture", stored, context);
    assert.deepEqual(loaded.integrity, definition.integrity);
    assert.deepEqual(loaded.sandbox, { root, network: true });
    assert.equal(mismatch(loaded.integrity), null);
    assert.throws(() => validator.normalize("fixture", { ...stored, integrity: undefined }, context), /reviewed and saved again/);
    assert.throws(() => validator.normalizeOne("fixture", { ...definition, env: { EXAMPLE: "fixture" } }, root), /pinned launcher/);
});

test("A02: the offline OAuth binding includes exact name, scope, workspace and destination", () => {
    const { bindingKey } = require("../../agent/mcp/McpOAuthStorage");
    const { normalizeEndpoint } = require("../../agent/mcp/transports/HttpTransport");
    const config = { name: "fixture-one", workspaceRoot: "/example/workspace", source: "user", origin: "fixture", transport: "http",
        url: "https://mcp.example.test", oauth: { authorization_server: "https://login.example.test" }, scope: "project", projects: ["one", "two"] };
    const key = (value, id) => bindingKey(value, id, String, normalizeEndpoint);
    const base = key(config, "one");
    assert.notEqual(base, key(config, "two"));
    assert.notEqual(base, key({ ...config, name: "fixture_one" }, "one"));
    assert.notEqual(base, key({ ...config, workspaceRoot: "/example/elsewhere" }, "one"));
    assert.notEqual(base, key({ ...config, url: "https://mcp.example.test/another" }, "one"));
    assert.throws(() => key(config, null), { code: "MCP_OAUTH_REQUIRED" });
});

test("A02: streamable HTTP keeps the negotiated header and renews its bound credentials once", async t => {
    const http = require("node:http");
    const { EventEmitter } = require("node:events");
    const { HttpTransport } = require("../../agent/mcp/transports/HttpTransport");
    const first = "fixture-initial";
    const renewed = "fixture-renewed";
    const transport = new HttpTransport({ url: "http://fixture.example.test" });
    transport.setProtocolVersion("2025-03-26");
    let refreshes = 0;
    transport.auth = { accessToken: async () => first, afterUnauthorized: async () => { refreshes++; return renewed; } };
    const recorded = [];
    t.mock.method(http, "request", (_url, options, callback) => {
        recorded.push(options.headers);
        const request = new EventEmitter();
        request.write = () => {};
        request.end = () => {
            const response = new EventEmitter();
            response.headers = {};
            response.destroy = () => {};
            response.statusCode = recorded.length === 1 ? 401 : 202;
            callback(response);
            response.emit("end");
        };
        return request;
    });
    await transport.post({ jsonrpc: "2.0", method: "notifications/initialized" });
    assert.equal(refreshes, 1);
    assert.deepEqual(recorded.map(headers => headers.authorization), [`Bearer ${first}`, `Bearer ${renewed}`]);
    assert.deepEqual(recorded.map(headers => headers["mcp-protocol-version"]), ["2025-03-26", "2025-03-26"]);
});

test("A53: pending sampling reserves quota before the in-memory model mock completes", async () => {
    const sampling = require("../../agent/mcp/McpInteractions");
    const config = { sampling: true, workspaceRoot: "/example/workspace" };
    const request = { maxTokens: 16, messages: [{ role: "user", content: { type: "text", text: "hello" } }] };
    const settings = require("../../agent/config");
    const original = settings.get;
    settings.get = key => ({ MCP_SAMPLING_ENABLED: true, MCP_SAMPLING_MAX_TOKENS: 16, MCP_SAMPLING_BUDGET_TOKENS: 20 })[key] ?? original(key);
    let finish;
    sampling.setModelCaller(() => new Promise(resolve => { finish = resolve; }));
    try {
        const pending = sampling.sample("offline-fixture", config, request);
        assert.equal(sampling.usage("offline-fixture", config).reserved_tokens, 18);
        await assert.rejects(sampling.sample("offline-fixture", config, request), /sampling budget limit/);
        finish({ choices: [{ message: { content: "world" } }], usage: { total_tokens: 8 } });
        assert.equal((await pending).content.text, "world");
        assert.equal(sampling.usage("offline-fixture", config).used_tokens, 8);
        assert.equal(sampling.usage("offline-fixture", config).reserved_tokens, 0);
    } finally {
        sampling.resetSampling("offline-fixture");
        sampling.setModelCaller(null);
        settings.get = original;
    }
});

test("A53: sampling rate admission follows the connection's bound project", async () => {
    const sampling = require("../../agent/mcp/McpInteractions");
    const config = { sampling: true, workspaceRoot: "/example/workspace" };
    const request = { maxTokens: 16, messages: [{ role: "user", content: { type: "text", text: "hello" } }] };
    const settings = require("../../agent/config");
    const original = settings.get;
    const key = "offline-rate-fixture";
    settings.get = name => ({ MCP_SAMPLING_ENABLED: true, MCP_SAMPLING_MAX_TOKENS: 16, MCP_SAMPLING_BUDGET_TOKENS: 20000 })[name] ?? original(name);
    sampling.setModelCaller(async () => ({ choices: [{ message: { content: "fixture" } }], usage: { total_tokens: 4 } }));
    try {
        for (let index = 0; index < 12; index++) await sampling.sample(key, config, request, "project-a");
        await assert.rejects(() => sampling.sample(key, config, request, "project-a"), /sampling rate limit/);
        assert.equal(sampling.usage(key, config, "project-a").used_tokens, 48);
        assert.equal(sampling.usage(key, config, "project-b").used_tokens, 0);
        await sampling.sample(key, config, request, "project-b");
        assert.equal(sampling.usage(key, config, "project-b").used_tokens, 4);
    } finally {
        sampling.resetSampling(key);
        sampling.setModelCaller(null);
        settings.get = original;
    }
});

test("A02/A07: project identities keep separate MCP manager caches even on the same root", () => {
    const { createMcpManagerRegistry } = require("../../agent/mcp/McpManagerRegistry");
    class OfflineManager { constructor(root, projectId) { this.root = root; this.projectId = projectId; } }
    const { manager } = createMcpManagerRegistry({ McpManager: OfflineManager, settings: { get: () => null }, currentProject: () => null });
    const root = require("node:path").resolve("offline-workspace");
    assert.equal(manager.forRoot(root, "one"), manager.forRoot(root, "one"));
    assert.equal(manager.forRoot(root, "one").projectId, "one");
    assert.notEqual(manager.forRoot(root, "one"), manager.forRoot(root, "two"));
    assert.notEqual(manager.forRoot(root, "one"), manager.forRoot(root));
});
