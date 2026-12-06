"use strict";

/*
|--------------------------------------------------------------------------
| One provider resolution for every role (model/provider bug package)
|--------------------------------------------------------------------------
|
|   1  the summariser / sub-agents resolve their provider's base URL, key
|      and headers from PROVIDERS exactly like MAIN (the reported
|      "(invalid endpoint URL)" for numes/deepseek/... on SUMMARY)
|   3  no virtual "default": default/ and unknown prefixes are errors
|   5  no endpoint → code no_endpoint before anything is sent
|   7  --model / /model applies to MAIN only
|   9  an empty L1–L3 / SUMMARY inherits MAIN's model (inherited:MAIN)
|--------------------------------------------------------------------------
*/

const assert = require("assert");
const path = require("path");
const test = require("node:test");

const REPO = path.resolve(__dirname, "..", "..");
const { definitionOf } = require(path.join(REPO, "agent", "config", "SettingsSchema"));
const { createEndpointProfiles } = require(path.join(REPO, "agent", "providers", "EndpointProfiles"));
const { createAgentRequestExecutor } = require(path.join(REPO, "agent", "providers", "AgentRequestExecutor"));
const { createRateLimiter } = require(path.join(REPO, "agent", "providers", "RateLimiter"));
const { resolveProvider } = require(path.join(REPO, "agent", "providers", "ProviderResolution"));

const NUMES = "https://numes.example/api/v1";
const PROVIDERS = JSON.stringify([
    { id: "numes", type: "openai-compatible", baseUrl: NUMES, apiKey: "" },
    { id: "pa", type: "openai-compatible", baseUrl: "https://pa.example/v1", apiKey: "" }
]);

const OK_BODY = JSON.stringify({
    choices: [{ message: { role: "assistant", content: "done" }, finish_reason: "stop" }]
});


/* a settings store: the given values over the schema defaults */
function store(values = {}) {
    return {
        get: key => (Object.prototype.hasOwnProperty.call(values, key) ? values[key] : definitionOf(key).default),
        sourceOf: key => (Object.prototype.hasOwnProperty.call(values, key) ? "override" : "default")
    };
}


function profilesFor(values) {
    return createEndpointProfiles({ settings: store(values), schemaAllowed: () => true });
}


function executorFor(values, sent) {
    const settings = store({ MODEL_STREAM: false, MAX_REQUEST_RETRIES: 0, ...values });
    const profiles = createEndpointProfiles({ settings, schemaAllowed: () => true });
    return createAgentRequestExecutor({
        transport: {
            async request(req) {
                sent.push({ url: req.url, headers: req.headers, body: JSON.parse(req.body) });
                return {
                    status: 200,
                    headers: { get: () => "application/json" },
                    header: () => null,
                    text: async () => OK_BODY,
                    json: async () => JSON.parse(OK_BODY),
                    body: null
                };
            }
        },
        settings,
        logs: { record() {}, error() {}, warn() {} },
        endpointFor: profiles.endpointFor,
        buildAgentRequest: ({ messages, role }) => ({ model: profiles.endpointFor(role, null).model, messages }),
        assertRunActive() {},
        events: { emit() {} },
        createRequestSignal: () => {
            const controller = new AbortController();
            return { signal: controller.signal, reason: null, release() {} };
        },
        isRunCancelled: () => false,
        isRetryableStatus: () => false,
        logLine() {},
        limiter: createRateLimiter()
    });
}


test("item 1: the summariser resolves numes/... from PROVIDERS like MAIN (no invalid endpoint)", () => {
    const profiles = profilesFor({
        PROVIDERS,
        ENDPOINT_MAIN_MODEL: "pa/main-model",
        ENDPOINT_SUMMARY_MODEL: "numes/deepseek/deepseek-v4.1-flash:free"
    });

    const summary = profiles.endpointFor("SUMMARY", null);
    assert.equal(summary.model, "deepseek/deepseek-v4.1-flash:free");
    assert.equal(summary.model_source, "layer");
    assert.equal(summary.provider, "numes");
    assert.equal(summary.provider_id, "numes");
    assert.equal(summary.base_url, NUMES);
    assert.equal(summary.endpoint, `${NUMES}/chat/completions`);
    assert.equal(summary.endpoint_error, undefined);

    const main = profiles.endpointFor("MAIN", null);
    assert.equal(main.endpoint, "https://pa.example/v1/chat/completions");

    /* a sub-agent (L1–L3) with its own ref goes the same way */
    const l2 = profilesFor({ PROVIDERS, ENDPOINT_L2_MODEL: "numes/qwen" }).endpointFor("L2", { name: "coder" });
    assert.equal(l2.endpoint, `${NUMES}/chat/completions`);
    assert.equal(l2.provider, "numes");
});


test("item 1: a summariser request really goes to the provider's URL", async () => {
    const sent = [];
    const executor = executorFor({
        PROVIDERS,
        ENDPOINT_MAIN_MODEL: "pa/main-model",
        ENDPOINT_SUMMARY_MODEL: "numes/deepseek/deepseek-v4.1-flash:free"
    }, sent);

    await executor.sendAgentRequest({
        messages: [{ role: "user", content: "digest" }],
        agentDefinition: { name: "summariser" },
        responseFormat: null,
        role: "SUMMARY",
        scope: "summary"
    });

    assert.equal(sent.length, 1);
    assert.ok(sent[0].url.startsWith(NUMES), `sent to ${sent[0].url}`);
    assert.equal(sent[0].body.model, "deepseek/deepseek-v4.1-flash:free");
});


test("item 1/5: an unknown provider prefix is refused before sending, naming role and provider", async () => {
    const sent = [];
    /* the reported setup: the layer names numes, PROVIDERS does not have it */
    const executor = executorFor({ ENDPOINT_MAIN_MODEL: "m", ENDPOINT_SUMMARY_MODEL: "numes/deepseek/deepseek-v4.1-flash:free" }, sent);

    await assert.rejects(
        executor.sendAgentRequest({ messages: [], agentDefinition: null, responseFormat: null, role: "SUMMARY", scope: "summary" }),
        error => error.code === "unknown_provider" && /SUMMARY/.test(error.message) && /"numes"/.test(error.message)
    );
    assert.equal(sent.length, 0, "nothing was POSTed");
});


test("item 5: a bare model with no explicit endpoint is no_endpoint", async () => {
    const sent = [];
    const executor = executorFor({ PROVIDERS, ENDPOINT_MAIN_MODEL: "plain-model" }, sent);

    await assert.rejects(
        executor.sendAgentRequest({ messages: [], agentDefinition: null, responseFormat: null, role: "MAIN", scope: "main" }),
        error => error.code === "no_endpoint" && /role MAIN/.test(error.message) && /numes, pa/.test(error.message)
    );
    assert.equal(sent.length, 0);

    /* with an explicit AGENT_BASE_URL the bare model runs there */
    const resolved = resolveProvider(store({ AGENT_BASE_URL: "http://127.0.0.1:9/v1" }), "MAIN", "plain-model");
    assert.equal(resolved.endpoint, "http://127.0.0.1:9/v1/chat/completions");
    assert.equal(resolved.provider_source, "AGENT_BASE_URL");
});


test("item 3: default/ is an error and there is no hardcoded endpoint", () => {
    const resolved = resolveProvider(store({ PROVIDERS }), "MAIN", "default/gpt-4o");
    assert.equal(resolved.error.code, "unknown_provider");
    assert.match(resolved.error.message, /no "default" provider/);

    const none = profilesFor({ ENDPOINT_MAIN_MODEL: "m" }).endpointFor("MAIN", null);
    assert.equal(none.endpoint, "", "no built-in endpoint");
    assert.equal(none.endpoint_error.code, "no_endpoint");
    assert.ok(!/4414|smart_routing/.test(JSON.stringify(none)));

    const settingsDefs = require(path.join(REPO, "agent", "config", "settings-definitions", "01.js"));
    assert.equal(settingsDefs.find(item => item.key === "AGENT_BASE_URL").default, "");
});


test("item 9: empty L1–L3 and SUMMARY inherit MAIN's model as inherited:MAIN", () => {
    const profiles = profilesFor({ PROVIDERS, ENDPOINT_MAIN_MODEL: "numes/big", ENDPOINT_L2_MODEL: "pa/small" });

    for (const role of ["L1", "L3", "SUMMARY"]) {
        const profile = profiles.endpointFor(role, null);
        assert.equal(profile.model, "big", role);
        assert.equal(profile.model_source, "inherited:MAIN", role);
        assert.equal(profile.provider, "numes", role);
        assert.equal(profile.endpoint, `${NUMES}/chat/completions`, role);
    }

    const own = profiles.endpointFor("L2", null);
    assert.equal(own.model_source, "layer");
    assert.equal(own.provider, "pa");

    /* with no MAIN model nothing is inherited: the role has no model */
    const empty = profilesFor({ PROVIDERS }).endpointFor("SUMMARY", null);
    assert.equal(empty.model, "");
    assert.equal(empty.model_source, "");

    /* the overview shows the source per role */
    const overview = profiles.endpointOverview({ detail: true });
    assert.deepEqual(overview.map(item => item.model_source), ["layer", "inherited:MAIN", "layer", "inherited:MAIN", "inherited:MAIN"]);
    assert.deepEqual(overview.map(item => item.provider), ["numes", "numes", "pa", "numes", "numes"]);
});


test("item 7: the session --model override applies to MAIN only", () => {
    const profiles = profilesFor({ PROVIDERS, ENDPOINT_MAIN_MODEL: "pa/layer-main", ENDPOINT_SUMMARY_MODEL: "numes/sum" });

    profiles.setModelOverride("numes/cli-pick");

    const main = profiles.endpointFor("MAIN", null);
    assert.equal(main.model, "cli-pick");
    assert.equal(main.model_source, "console");
    assert.equal(main.provider, "numes");

    const summary = profiles.endpointFor("SUMMARY", null);
    assert.equal(summary.model, "sum", "the summariser keeps its own layer");
    assert.equal(summary.model_source, "layer");

    /* an empty layer inherits MAIN's LAYER model, not the session pick */
    const l1 = profiles.endpointFor("L1", null);
    assert.equal(l1.model, "layer-main");
    assert.equal(l1.model_source, "inherited:MAIN");

    profiles.setModelOverride("");
    assert.equal(profiles.endpointFor("MAIN", null).model_source, "layer");
});


test("item 6: AGENT_MODEL is never read as a model", () => {
    const profiles = profilesFor({ PROVIDERS });
    const previous = process.env.AGENT_MODEL;
    process.env.AGENT_MODEL = "pa/from-env";
    try {
        assert.equal(profiles.endpointFor("MAIN", null).model, "");
        assert.equal(profiles.endpointFor("SUMMARY", null).model, "");
    } finally {
        if (previous === undefined) delete process.env.AGENT_MODEL;
        else process.env.AGENT_MODEL = previous;
    }
});


test("headers come from the resolved provider type", () => {
    const anth = JSON.stringify([{ id: "pa", type: "anthropic", baseUrl: "https://api.anthropic.com", apiKey: "" }]);
    const resolved = resolveProvider(store({ PROVIDERS: anth }), "L1", "pa/claude");
    assert.equal(resolved.provider_type, "anthropic");
    assert.equal(resolved.endpoint, "https://api.anthropic.com");

    const primary = resolveProvider(store({ AGENT_BASE_URL: "https://x.example/v1", AGENT_API_KEY: "k1" }), "MAIN", "m");
    assert.deepEqual(primary.headers, { Authorization: "Bearer k1" });
});
