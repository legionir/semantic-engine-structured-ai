"use strict";

/*
| Item 2: "the model list does not refresh". The server kept a successful
| list for the life of the process (expiresAt Infinity), a failed layer
| showed MAIN's list, and nothing could force a fetch. Now: a 5 min TTL,
| `refresh: true`, failures cached briefly and only as the error, and
| every listing says when it was fetched.
*/

const assert = require("assert");
const test = require("node:test");
const ModelCatalog = require("../../agent/providers/ModelCatalog");

const PROVIDERS = JSON.stringify([
    { id: "p1", type: "openai-compatible", baseUrl: "https://p1.example/v1", apiKey: "" },
    { id: "p2", type: "openai-compatible", baseUrl: "https://p2.example/v1", apiKey: "" }
]);

const store = values => ({ get: key => values[key] ?? "", sourceOf: () => "override" });

function scriptedTransport(lists) {
    const calls = [];
    return {
        calls,
        request: async options => {
            calls.push(options.url);
            const next = lists.shift();
            if (next instanceof Error) throw next;
            if (typeof next === "number") return { status: next, text: async () => "{}" };
            return { status: 200, text: async () => JSON.stringify({ data: next.map(id => ({ id })) }) };
        }
    };
}


test("a successful list expires after the TTL instead of living forever", async () => {
    ModelCatalog.clearModelCatalogCache();
    const settingsStore = store({ PROVIDERS });
    const transport = scriptedTransport([["a"], ["a", "b-new"]]);
    const realNow = Date.now;

    try {
        const first = await ModelCatalog.listModelsDetailed({ provider: "p1", settingsStore, transport });
        assert.deepEqual(first.models, ["a"]);
        assert.ok(!Number.isNaN(Date.parse(first.fetchedAt)), "fetchedAt is an ISO time");

        const cached = await ModelCatalog.listModels({ provider: "p1", settingsStore, transport });
        assert.deepEqual(cached, ["a"], "within the TTL the cache answers");
        assert.equal(transport.calls.length, 1);

        const start = realNow();
        Date.now = () => start + ModelCatalog.catalogTtlMs(settingsStore) + 1;
        const later = await ModelCatalog.listModels({ provider: "p1", settingsStore, transport });
        assert.deepEqual(later, ["a", "b-new"], "after the TTL the provider is asked again");
        assert.equal(transport.calls.length, 2);
    } finally {
        Date.now = realNow;
    }
});


test("MODEL_CATALOG_TTL_MS sets the reuse window; 0 fetches every time", async () => {
    assert.equal(ModelCatalog.catalogTtlMs(store({})), 300000, "5 min by default");
    ModelCatalog.clearModelCatalogCache();
    const settingsStore = store({ PROVIDERS, MODEL_CATALOG_TTL_MS: 0 });
    const transport = scriptedTransport([["a"], ["a", "b"]]);
    await ModelCatalog.listModels({ provider: "p1", settingsStore, transport });
    await new Promise(resolve => setTimeout(resolve, 2));
    assert.deepEqual(await ModelCatalog.listModels({ provider: "p1", settingsStore, transport }), ["a", "b"]);
});


test("refresh: true fetches now, past the cache", async () => {
    ModelCatalog.clearModelCatalogCache();
    const settingsStore = store({ PROVIDERS });
    const transport = scriptedTransport([["a"], ["a", "fresh"]]);

    await ModelCatalog.listModels({ provider: "p1", settingsStore, transport });
    const refreshed = await ModelCatalog.listModelsDetailed({ provider: "p1", settingsStore, transport, refresh: true });

    assert.deepEqual(refreshed.models, ["a", "fresh"]);
    assert.equal(transport.calls.length, 2);
});


test("a failure is never cached as an empty list, and refresh retries it at once", async () => {
    ModelCatalog.clearModelCatalogCache();
    const settingsStore = store({ PROVIDERS });
    const transport = scriptedTransport([503, ["back"]]);

    await assert.rejects(ModelCatalog.listModels({ provider: "p1", settingsStore, transport }), /HTTP 503/);
    /* within the 10 s failure window the same ERROR comes back, not [] */
    await assert.rejects(ModelCatalog.listModels({ provider: "p1", settingsStore, transport }), /HTTP 503/);
    assert.equal(transport.calls.length, 1);

    const again = await ModelCatalog.listModels({ provider: "p1", settingsStore, transport, refresh: true });
    assert.deepEqual(again, ["back"]);
});


test("a layer whose provider fails reports its error and no list — never MAIN's list", async () => {
    ModelCatalog.clearModelCatalogCache();
    const settingsStore = store({ PROVIDERS, ENDPOINT_MAIN_MODEL: "p1/m", ENDPOINT_SUMMARY_MODEL: "p2/s" });
    const transport = {
        calls: [],
        request: async options => {
            transport.calls.push(options.url);
            if (options.url.startsWith("https://p2.example")) return { status: 500, text: async () => "{}" };
            return { status: 200, text: async () => JSON.stringify({ data: [{ id: "m" }] }) };
        }
    };

    const catalog = await ModelCatalog.listModelCatalog({ settingsStore, transport });

    assert.deepEqual(catalog.byRole.MAIN, ["m"]);
    assert.deepEqual(catalog.byRole.SUMMARY, [], "p2's failure is not papered over with p1's models");
    assert.match(catalog.errors.SUMMARY, /HTTP 500/);
    assert.ok(catalog.fetched_at.MAIN, "MAIN's list says when it was fetched");
    assert.deepEqual(catalog.byRole.L1, ["m"], "an empty layer inherits MAIN's list (item 9)");
    assert.ok(transport.calls.every(url => /^https:\/\/p[12]\.example\/v1\/models$/.test(url)), "each list uses its provider's own base URL");
});


test("a role inheriting MAIN's provider lists from that provider, with no AGENT_BASE_URL", async () => {
    ModelCatalog.clearModelCatalogCache();
    const settingsStore = store({ PROVIDERS, ENDPOINT_MAIN_MODEL: "p2/x" });
    const transport = scriptedTransport([["x", "y"]]);

    const models = await ModelCatalog.listModels({ role: "SUMMARY", settingsStore, transport });
    assert.deepEqual(models, ["x", "y"]);
    assert.equal(transport.calls[0], "https://p2.example/v1/models");
});


test("no model and no endpoint is a clear 400, not a request to a made-up URL", async () => {
    ModelCatalog.clearModelCatalogCache();
    const transport = scriptedTransport([]);
    await assert.rejects(
        ModelCatalog.listModels({ role: "MAIN", settingsStore: store({}), transport }),
        error => error.status === 400 && /no model and no endpoint/.test(error.message)
    );
    assert.equal(transport.calls.length, 0);
});
