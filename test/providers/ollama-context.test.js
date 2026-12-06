"use strict";

/*
| Plan I4: Ollama gets the context window (num_ctx), learned from /api/show
| when none is configured, and the context manager compacts against it.
*/

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.AGENT_VERBOSE = "0";
process.env.WORKSPACE_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "ollama-ctx-"));
process.env.STRUCTURED_AI_DATA_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "ollama-ctx-home-"));

const REPO = path.resolve(__dirname, "..", "..");
const { OllamaProvider } = require(path.join(REPO, "agent", "providers", "OllamaProvider"));
const ModelWindows = require(path.join(REPO, "agent", "providers", "ModelWindows"));
const { ProviderRouter, warnOllamaByCompat } = require(path.join(REPO, "agent", "providers", "ProviderRouter"));

const results = [];

async function test(name, fn) {
    try {
        await fn();
        results.push(true);
        console.log(`  ok   ${name}`);
    } catch (error) {
        results.push(false);
        console.log(`  FAIL ${name}\n       ${error && error.stack || error}`);
    }
}

function fakeServer(contextLength) {
    const calls = [];
    return {
        calls,
        async request(req) {
            calls.push({ url: req.url, body: JSON.parse(req.body || "{}") });
            const body = /\/api\/show$/.test(req.url)
                ? { model_info: contextLength ? { "general.architecture": "llama", "llama.context_length": contextLength } : {} }
                : { model: "m", message: { role: "assistant", content: "hi" }, done: true, done_reason: "stop" };
            return { status: 200, header: () => null, text: async () => JSON.stringify(body) };
        }
    };
}

const request = { messages: [{ role: "user", content: "hello" }] };


async function main() {

    await test("the /api/chat body carries options.num_ctx from CONTEXT_WINDOW_TOKENS", async () => {
        const server = fakeServer(131072);
        const provider = new OllamaProvider({ provider: "ollama", model: "llama3", baseUrl: "http://a:11434", contextTokens: 8192 }, { transport: server });
        await provider.complete(request);
        assert.deepEqual(server.calls.map(call => call.url), ["http://a:11434/api/chat"], "a configured window is not asked for");
        assert.equal(server.calls[0].body.options.num_ctx, 8192);
    });

    await test("with no window configured it is read from /api/show once, capped at 32768, and remembered", async () => {
        ModelWindows.clear();
        const small = fakeServer(8192);
        const provider = new OllamaProvider({ provider: "ollama", model: "qwen:7b", baseUrl: "http://b:11434" }, { transport: small });
        await provider.complete(request);
        await provider.complete(request);
        assert.deepEqual(small.calls.map(call => call.url), ["http://b:11434/api/show", "http://b:11434/api/chat", "http://b:11434/api/chat"]);
        assert.deepEqual(small.calls[0].body, { model: "qwen:7b" });
        assert.equal(small.calls[1].body.options.num_ctx, 8192);
        assert.equal(ModelWindows.windowOf("qwen:7b"), 8192);

        const large = fakeServer(131072);
        await new OllamaProvider({ provider: "ollama", model: "llama3.1", baseUrl: "http://c:11434" }, { transport: large }).complete(request);
        assert.equal(large.calls[1].body.options.num_ctx, 32768, "a 128k model does not reserve 128k by default");
    });

    await test("a server that does not report a window still answers, without num_ctx", async () => {
        const server = fakeServer(0);
        await new OllamaProvider({ provider: "ollama", model: "x", baseUrl: "http://d:11434" }, { transport: server }).complete(request);
        assert.equal((server.calls[1].body.options || {}).num_ctx, undefined);
    });

    await test("the router passes CONTEXT_WINDOW_TOKENS to the Ollama adapter", async () => {
        const store = new Map(Object.entries({ AGENT_PROVIDER: "ollama", ENDPOINT_MAIN_MODEL: "m", AGENT_BASE_URL: "http://e:11434", CONTEXT_WINDOW_TOKENS: 4096, MAX_REQUEST_RETRIES: 0, RETRY_BASE_MS: 1 }));
        const settings = { get: key => store.has(key) ? store.get(key) : null, sourceOf: () => "env" };
        const server = fakeServer(0);
        const router = ProviderRouter.fromSettings({ settings, transport: server });
        await router.complete(request);
        assert.equal(server.calls.at(-1).body.options.num_ctx, 4096);
    });

    await test("the OpenAI-compatible route to :11434/v1 is warned about once", () => {
        assert.equal(warnOllamaByCompat({ provider: "openai-compatible", baseUrl: "http://localhost:11434/v1" }), true);
        assert.equal(warnOllamaByCompat({ provider: "openai-compatible", baseUrl: "http://localhost:11434/v1" }), false);
        assert.equal(warnOllamaByCompat({ provider: "ollama", baseUrl: "http://localhost:11434" }), false);
        assert.equal(warnOllamaByCompat({ provider: "openai-compatible", baseUrl: "https://api.example.com/v1" }), false);
    });

    await test("with a learned 8192 window, a prompt larger than it is compacted before it is sent", async () => {
        const runtime = require(path.join(REPO, "agent", "agent.js"));
        const { maintainContext } = require(path.join(REPO, "agent", "context", "ContextManager"));
        runtime.settings.set("CONTEXT_WINDOW_TOKENS", 0);
        runtime.settings.set("CONTEXT_SUMMARY", false);
        runtime.settings.set("ENDPOINT_MAIN_MODEL", "m");
        const model = runtime.settings.get("ENDPOINT_MAIN_MODEL");
        ModelWindows.clear();
        const messages = [{ role: "system", content: "rules" }, { role: "user", content: "task" }];
        for (let index = 0; index < 12; index++) {
            const id = `call_${index}`;
            messages.push({ role: "assistant", tool_calls: [{ id, type: "function", function: { name: "fs_read", arguments: JSON.stringify({ path: `${id}.txt` }) } }] });
            messages.push({ role: "tool", tool_call_id: id, content: `tool result ${index}: ${"data ".repeat(1200)}` });
        }
        assert.ok(JSON.stringify(messages).length < runtime.settings.get("MAX_CONTEXT_CHARS") * runtime.settings.get("CONTEXT_COMPACT_AT"), "the character budget alone would send it");
        assert.equal(await maintainContext(messages.map(message => ({ ...message })), "main"), null, "no known window: nothing is compacted");

        ModelWindows.remember(model, 8192);
        const copy = messages.map(message => ({ ...message }));
        const report = await maintainContext(copy, "main");
        assert.ok(report, "the learned window triggers compaction");
        assert.equal(report.context_window_tokens, 8192);
        assert.ok(report.tokens_after_estimated < 8192, JSON.stringify(report));
        runtime.settings.reset("CONTEXT_WINDOW_TOKENS");
        runtime.settings.reset("CONTEXT_SUMMARY");
        runtime.settings.reset("ENDPOINT_MAIN_MODEL");
    });

    console.log(`\n${results.filter(Boolean).length}/${results.length} passed`);
    process.exit(results.every(Boolean) ? 0 : 1);
}

main().catch(error => {
    console.error(error);
    process.exit(1);
});
