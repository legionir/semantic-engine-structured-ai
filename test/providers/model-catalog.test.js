"use strict";

const assert = require("assert");
const {
    listModels,
    listModelCatalog,
    clearModelCatalogCache,
    modelNames,
    requestFor
} = require("../../agent/providers/ModelCatalog");
const { catalogErrorKind } = require("../../agent/providers/CatalogErrorKind");

const fakeStore = values => ({
    get: key => values[key] ?? "",
    sourceOf: key => key === "AGENT_BASE_URL" ? "default" : "override"
});


async function main() {
    assert.deepStrictEqual(modelNames({ data: [{ id: "z" }, { id: "a" }, { id: "a" }] }), ["a", "z"]);
    assert.deepStrictEqual(modelNames({ models: [{ name: "llama3" }] }), ["llama3"]);
    assert.deepStrictEqual(modelNames({ modelSummaries: [{ modelId: "vendor.model" }] }), ["vendor.model"]);

    const openAiRequest = requestFor({
        provider: "openai-compatible",
        baseUrl: "https://example.test/v1/",
        apiKey: "secret",
        store: fakeStore({})
    });
    assert.equal(openAiRequest.url, "https://example.test/v1/models");
    assert.equal(openAiRequest.headers.authorization, "Bearer secret");

    let requested;
    const names = await listModels({
        role: "L2",
        settingsStore: fakeStore({
            AGENT_PROVIDER: "ollama",
            AGENT_BASE_URL: "http://localhost:11434/v1",
            ENDPOINT_L2_BASE_URL: "",
            ENDPOINT_L2_API_KEY: "",
            AGENT_API_KEY: ""
        }),
        transport: {
            request: async options => {
                requested = options;
                return { status: 200, text: async () => JSON.stringify({ models: [{ name: "qwen" }, { name: "llama" }] }) };
            }
        }
    });

    assert.equal(requested.url, "http://localhost:11434/api/tags");
    assert.deepStrictEqual(names, ["llama", "qwen"]);

    clearModelCatalogCache();
    const sharedSettings = fakeStore({
        AGENT_PROVIDER: "openai-compatible",
        AGENT_BASE_URL: "https://main.example/v1",
        AGENT_API_KEY: "shared-secret"
    });
    const sharedCalls = [];
    const sharedTransport = {
        request: async options => {
            sharedCalls.push(options.url);
            return { status: 200, text: async () => JSON.stringify({ data: [{ id: "main-model" }] }) };
        }
    };
    const sharedCatalog = await listModelCatalog({ settingsStore: sharedSettings, transport: sharedTransport });

    assert.equal(sharedCalls.length, 1, "unconfigured roles reuse the MAIN endpoint request");
    for (const role of ["MAIN", "L1", "L2", "L3", "SUMMARY"]) {
        assert.deepStrictEqual(sharedCatalog.byRole[role], ["main-model"]);
    }

    clearModelCatalogCache();
    const distinctSettings = fakeStore({
        AGENT_PROVIDER: "openai-compatible",
        AGENT_BASE_URL: "https://main.example/v1",
        AGENT_API_KEY: "shared-secret",
        ENDPOINT_L1_BASE_URL: "https://layer.example/v1"
    });
    const distinctCalls = [];
    const distinctCatalog = await listModelCatalog({
        settingsStore: distinctSettings,
        transport: {
            request: async options => {
                distinctCalls.push(options.url);
                const id = options.url.includes("layer.example") ? "layer-model" : "main-model";
                return { status: 200, text: async () => JSON.stringify({ data: [{ id }] }) };
            }
        }
    });

    assert.equal(distinctCalls.length, 2, "a newly configured endpoint adds one upstream request");
    assert.deepStrictEqual(distinctCatalog.byRole.MAIN, ["main-model"]);
    assert.deepStrictEqual(distinctCatalog.byRole.L1, ["layer-model"]);
    assert.deepStrictEqual(distinctCatalog.byRole.L2, ["main-model"]);

    assert.throws(() => requestFor({
        provider: "bedrock",
        baseUrl: "https://unused.invalid",
        apiKey: "",
        store: fakeStore({})
    }), /BEDROCK_ACCESS_KEY_ID/);

    /* the operator's model is the provider: with every layer holding a
       Provider/Model reference the catalogue lists from that provider
       even though the primary endpoint is gone entirely */
    clearModelCatalogCache();
    const providerOnly = fakeStore({
        AGENT_PROVIDER: "openai-compatible",
        AGENT_BASE_URL: "",
        AGENT_API_KEY: "",
        PROVIDERS: JSON.stringify([
            { id: "p1", type: "openai-compatible", baseUrl: "https://p1.example/v1", apiKey: "" },
            { id: "p2", type: "openai-compatible", baseUrl: "https://p2.example/v1", apiKey: "" }
        ]),
        ENDPOINT_MAIN_MODEL: "p1/test-model",
        ENDPOINT_L1_MODEL: "p2/other-model"
    });
    const providerCalls = [];
    const providerCatalog = await listModelCatalog({
        settingsStore: providerOnly,
        transport: {
            request: async options => {
                providerCalls.push(options.url);
                const models = options.url.startsWith("https://p1.example")
                    ? [{ id: "test-model" }, { id: "zzz" }]
                    : [{ id: "other-model" }];
                return { status: 200, text: async () => JSON.stringify({ data: models }) };
            }
        }
    });

    assert.ok(
        providerCalls.every(url => url.startsWith("https://p1.example/v1/models") || url.startsWith("https://p2.example/v1/models")),
        "both lists come from their provider, never from the deleted primary endpoint"
    );
    assert.equal(providerCalls.length, 2, "one call per distinct provider endpoint");
    assert.deepStrictEqual(providerCatalog.byRole.MAIN, ["test-model", "zzz"], "MAIN lists its provider");
    assert.deepStrictEqual(providerCatalog.byRole.L1, ["other-model"], "a layer with its own model lists its own provider");
    assert.deepStrictEqual(providerCatalog.byRole.L2, ["test-model", "zzz"], "a layer without its own model inherits MAIN");
    assert.deepStrictEqual(providerCatalog.byRole.SUMMARY, ["test-model", "zzz"], "SUMMARY inherits MAIN too");
    assert.equal(Object.keys(providerCatalog.errors).length, 0, "no layer reports an endpoint error");

    /* C3-3: a failed list says what kind of failure it was */
    assert.equal(catalogErrorKind({ status: 502, upstreamStatus: 401 }), "auth");
    assert.equal(catalogErrorKind({ status: 502, upstreamStatus: 403 }), "auth");
    assert.equal(catalogErrorKind({ status: 502, upstreamStatus: 404 }), "not_found");
    assert.equal(catalogErrorKind({ status: 502, upstreamStatus: 429 }), "rate_limited");
    assert.equal(catalogErrorKind({ status: 502, upstreamStatus: 503 }), "upstream");
    assert.equal(catalogErrorKind(new Error("The p1 model endpoint did not return valid JSON.")), "bad_response");
    assert.equal(catalogErrorKind(Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:9"), { code: "ECONNREFUSED" })), "unreachable");
    assert.equal(catalogErrorKind(new Error("request timed out after 20000 ms")), "unreachable");
    assert.equal(catalogErrorKind({ status: 400, message: "Role L1 has no model and no endpoint" }), "config");
    assert.equal(catalogErrorKind(new Error("something odd")), "unknown");
    assert.equal(catalogErrorKind({ kind: "auth", message: "x" }), "auth", "a kind already set is kept");

    const refused = await listModelCatalog({
        settingsStore: fakeStore({ AGENT_PROVIDER: "openai-compatible", AGENT_BASE_URL: "https://down.example/v1", AGENT_API_KEY: "k" }),
        transport: { request: async () => ({ status: 401, text: async () => "{}" }) },
        refresh: true
    }).then(() => null, error => error);
    assert.ok(refused, "every role failed: the catalog throws");
    assert.equal(refused.kind, "auth", "the thrown catalog error carries its kind");
    assert.equal(refused.error_kinds.MAIN, "auth");

    console.log("  ok   model catalog normalizes provider responses and fetches layer models over the configured transport");
    console.log("  ok   a Provider/Model reference lists from that provider with no primary endpoint at all");
    console.log("\n1/1 passed");
}

main().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
