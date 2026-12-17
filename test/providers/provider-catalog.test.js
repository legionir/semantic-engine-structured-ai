"use strict";

/*
|--------------------------------------------------------------------------|
| Plan phase 2: PROVIDERS, Provider/Model references, layer routing
|--------------------------------------------------------------------------|
|
| Everything here runs against the recorded answers in
| test/fixtures/providers.json — no network:
|
|   - PROVIDERS validation (ids, types, baseUrl, ${secret:NAME} keys)
|   - Provider/Model refs split on the first slash, unknown ids fail
|   - Main -> Anthropic, L1 -> OpenAI, L2 -> OpenRouter via the layers
|   - a layer's fallbacks: 429 moves on and records routing.fallback
|   - usage grouped by provider / model, totals unchanged
|   - GET /api/models?provider= (ModelCatalog): 404 for an unknown id
|   - the doctor's one line per provider, never a key
|   - WorkspaceTrust locks PROVIDERS and every ENDPOINT_* key
|--------------------------------------------------------------------------|
*/

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const DATA_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "provider-catalog-data-"));
const TRUST_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "provider-catalog-trust-"));

process.env.STRUCTURED_AI_DATA_HOME = DATA_HOME;
process.env.STRUCTURED_AI_TRUST_FILE = path.join(TRUST_HOME, "trusted-workspaces.json");

const REPO = path.resolve(__dirname, "..", "..");

const FIXTURES = JSON.parse(
    fs.readFileSync(path.join(REPO, "test", "fixtures", "providers.json"), "utf8")
);

const settings = require(path.join(REPO, "agent", "config"));
const ProviderCatalog = require(path.join(REPO, "agent", "providers", "ProviderCatalog"));
const { parseShort } = require(path.join(REPO, "agent", "providers", "ProviderConfig"));
const { routedConfig, hasMultiProviderConfig } = require(path.join(REPO, "agent", "providers", "RoleProfileOverrides"));
const { ProviderRouter } = require(path.join(REPO, "agent", "providers", "ProviderRouter"));
const { createEndpointProfiles } = require(path.join(REPO, "agent", "providers", "EndpointProfiles"));
const ModelCatalog = require(path.join(REPO, "agent", "providers", "ModelCatalog"));
const UsageRepository = require(path.join(REPO, "agent", "persistence", "UsageRepository"));
const WorkspaceTrust = require(path.join(REPO, "agent", "projects", "WorkspaceTrust"));
const { providerChecks } = require(path.join(REPO, "agent", "cli", "ProviderDoctor"));
const SecretStore = require(path.join(REPO, "agent", "secrets", "SecretStore"));

const ENVELOPE = JSON.stringify({
    version: "1.0",
    action: "final",
    tool_calls: null,
    delegations: null,
    response: { type: "text", content: "done" },
    data: null,
    error: null,
    performed: null
});

const PROVIDER_KEYS = [
    "PROVIDERS",
    "PROVIDER_ROLES",
    "ENDPOINT_MAIN_MODEL",
    "ENDPOINT_L1_MODEL",
    "ENDPOINT_L2_MODEL",
    "ENDPOINT_SUMMARY_MODEL",
    "ENDPOINT_MAIN_FALLBACKS",
    "ENDPOINT_MAIN_BASE_URL",
    "AGENT_PROVIDER",
    "AGENT_API_KEY",
    "AGENT_BASE_URL"
];

const results = [];

async function test(name, fn) {
    try {
        await fn();
        results.push(true);
        console.log(`  ok   ${name}`);
    } catch (error) {
        results.push(false);
        console.log(`  FAIL ${name}`);
        console.log(`       ${error && error.message}`);
    }
}

function resetProviderSettings() {
    for (const key of PROVIDER_KEYS) settings.reset(key);
}

const ok = body => ({ status: 200, body });
const failure = error => ({ status: error.status, headers: error.headers, body: error.body });

function transport(handler) {
    const calls = [];
    return {
        calls,
        async request(req) {
            calls.push(req);
            const answer = await handler(req, calls.length);
            const headers = {};
            for (const [key, value] of Object.entries(answer.headers || {})) {
                headers[key.toLowerCase()] = String(value);
            }
            const bytes = Buffer.from(
                typeof answer.body === "string" ? answer.body : JSON.stringify(answer.body === undefined ? {} : answer.body)
            );
            return {
                status: answer.status || 200,
                header: name => (Object.prototype.hasOwnProperty.call(headers, String(name).toLowerCase())
                    ? headers[String(name).toLowerCase()]
                    : null),
                text: async () => bytes.toString("utf8"),
                body: (async function* () { yield bytes; })()
            };
        }
    };
}

/* $TEXT in a recorded answer is replaced by the envelope (as p11 does) */
function substitute(value, text) {
    const walk = item => {
        if (typeof item === "string") return item === "$TEXT" ? text : item;
        if (Array.isArray(item)) return item.map(walk);
        if (item && typeof item === "object") {
            const out = {};
            for (const [key, child] of Object.entries(item)) out[key] = walk(child);
            return out;
        }
        return item;
    };
    return walk(JSON.parse(JSON.stringify(value)));
}

/* the recorded answer for whichever provider the router picked */
function chatAnswer(req) {
    const fixture = Object.values(FIXTURES.providers).find(item => item.url === req.url)
        || FIXTURES.providers["openai-compatible"];
    return ok(substitute(fixture.chat, ENVELOPE));
}

const TWO_PROVIDERS = JSON.stringify([
    { id: "p-anth", type: "anthropic", baseUrl: "https://api.anthropic.com", apiKey: "" },
    { id: "p-oai", type: "openai", baseUrl: "https://api.openai.com/v1", apiKey: "" },
    { id: "p-orouter", type: "openrouter", baseUrl: "https://openrouter.ai/api/v1", apiKey: "" }
]);

const profiles = createEndpointProfiles({
    settings,
    schemaAllowed: () => true
});

function requestBody() {
    return {
        model: "auto-switch",
        messages: [{ role: "user", content: "Say done." }],
        temperature: 0.2
    };
}


async function main() {

    await test("PROVIDERS validates ids, types, baseUrl and ${secret:NAME} keys", () => {
        const entries = ProviderCatalog.parse(TWO_PROVIDERS);
        assert.deepEqual(entries.map(entry => entry.id), ["p-anth", "p-oai", "p-orouter"]);

        const bad = [
            [JSON.stringify([{ id: "p-anth", type: "anthropic", baseUrl: "https://api.anthropic.com" },
                { id: "p-anth", type: "openai", baseUrl: "https://api.openai.com/v1" }]), /duplicate id/],
            [JSON.stringify([{ id: "Bad/id", type: "openai", baseUrl: "https://x.test/v1" }]), /must match/],
            [JSON.stringify([{ id: "default", type: "openai", baseUrl: "https://x.test/v1" }]), /reserved/],
            [JSON.stringify([{ id: "p1", type: "not-a-provider", baseUrl: "https://x.test/v1" }]), /type must be/],
            [JSON.stringify([{ id: "p1", type: "openai" }]), /baseUrl is required/],
            [JSON.stringify([{ id: "p1", type: "openai", baseUrl: "ftp://x.test" }]), /http\(s\) URL/],
            [JSON.stringify([{ id: "p1", type: "openai", baseUrl: "https://x.test/v1", apiKey: "sk-raw" }]), /secret:NAME/],
            ["{not json", /not valid JSON/],
            [JSON.stringify({ id: "p1" }), /JSON list/]
        ];

        for (const [raw, pattern] of bad) {
            assert.throws(() => ProviderCatalog.parse(raw), pattern, raw);
        }
    });

    await test("Provider/Model refs split on the first slash; unknown ids are a clear error", () => {
        const entries = ProviderCatalog.parse(TWO_PROVIDERS);
        const withP3 = ProviderCatalog.parse(JSON.stringify([
            { id: "p3", type: "openai-compatible", baseUrl: "http://127.0.0.1:4414/v1", apiKey: "" }
        ]));

        assert.deepEqual(ProviderCatalog.resolveRef("p3/qwen/qwen-2.5", withP3),
            { providerId: "p3", model: "qwen/qwen-2.5" });
        assert.deepEqual(ProviderCatalog.resolveRef("p-oai/gpt-4.1", entries), { providerId: "p-oai", model: "gpt-4.1" });
        assert.deepEqual(ProviderCatalog.resolveRef("p-orouter/qwen/qwen-2.5", entries),
            { providerId: "p-orouter", model: "qwen/qwen-2.5" });
        /* item 3: no virtual "default" provider — a bare model names none */
        assert.deepEqual(ProviderCatalog.resolveRef("gpt-4o", entries), { providerId: null, model: "gpt-4o" });
        assert.throws(() => ProviderCatalog.resolveRef("default/x", entries),
            error => error.code === "unknown_provider" && /no "default" provider/.test(error.message));
        assert.throws(() => ProviderCatalog.resolveRef("default/x", [], { primaryEndpoint: true }),
            /no "default" provider/, "default/ is refused even with an explicit endpoint");
        assert.equal(ProviderCatalog.resolveRef("", entries), null);

        /* an empty PROVIDERS is no catch-all: a prefix is an error… */
        assert.throws(() => ProviderCatalog.resolveRef("numes/deepseek/x", []),
            error => error.code === "unknown_provider" && /"numes"/.test(error.message) && /PROVIDERS is empty/.test(error.message));
        /* …unless an explicit endpoint (AGENT_BASE_URL) takes the whole name */
        assert.deepEqual(ProviderCatalog.resolveRef("p3/qwen", [], { primaryEndpoint: true }), { providerId: null, model: "p3/qwen" });

        /* with PROVIDERS configured the id must be known */
        assert.throws(() => ProviderCatalog.resolveRef("p3/qwen", entries), /unknown provider id "p3"/);
        assert.throws(() => ProviderCatalog.resolveRef("p3/qwen", entries, { primaryEndpoint: true }), /unknown provider id "p3"/);

        /* the legacy short form keeps working */
        assert.deepEqual(parseShort("anthropic:claude-x"), { provider: "anthropic", model: "claude-x" });
        assert.deepEqual(parseShort("plain-model"), { model: "plain-model" });
    });

    await test("a key is only a ${secret:NAME} reference resolved from the SecretStore", () => {
        SecretStore.set("P12_CATALOG_KEY", "sk-recorded-not-raw");
        try {
            const [entry] = ProviderCatalog.parse(JSON.stringify([
                { id: "p1", type: "openai", baseUrl: "https://x.test/v1", apiKey: "${secret:P12_CATALOG_KEY}" }
            ]));
            assert.equal(ProviderCatalog.resolveApiKey(entry), "sk-recorded-not-raw");
            assert.throws(() => ProviderCatalog.parse(JSON.stringify([
                { id: "p1", type: "openai", baseUrl: "https://x.test/v1", apiKey: "sk-raw" }
            ])), /secret:NAME/);
        } finally {
            SecretStore.remove("P12_CATALOG_KEY");
        }
    });

    await test("layers route Main to Anthropic, L1 to OpenAI and L2 to OpenRouter", async () => {
        try {
            resetProviderSettings();
            settings.set("PROVIDERS", TWO_PROVIDERS);
            settings.set("ENDPOINT_MAIN_MODEL", "p-anth/claude-opus-4-1");
            settings.set("ENDPOINT_L1_MODEL", "p-oai/gpt-4.1");
            settings.set("ENDPOINT_L2_MODEL", "p-orouter/qwen/qwen-2.5");

            const mainProfile = profiles.endpointFor("MAIN", null);
            assert.equal(mainProfile.model, "claude-opus-4-1", "the profile carries the model part only");

            const t = transport(chatAnswer);
            const router = new ProviderRouter({ config: routedConfig(settings, mainProfile), transport: t });

            const answer = await router.complete(requestBody(), { role: "MAIN" });
            assert.equal(answer.routing.provider, "anthropic");
            assert.equal(t.calls[0].url, "https://api.anthropic.com/v1/messages");
            assert.equal(JSON.parse(t.calls[0].body).model, "claude-opus-4-1");

            const l1 = profiles.endpointFor("L1", null);
            const answerL1 = await router.complete(requestBody(), { role: "L1" });
            assert.equal(answerL1.routing.provider, "openai");
            assert.equal(t.calls[1].url, "https://api.openai.com/v1/chat/completions");
            assert.equal(JSON.parse(t.calls[1].body).model, "gpt-4.1");

            const l2 = profiles.endpointFor("L2", null);
            const answerL2 = await router.complete(requestBody(), { role: "L2" });
            assert.equal(answerL2.routing.provider, "openrouter");
            assert.equal(t.calls[2].url, "https://openrouter.ai/api/v1/chat/completions");
            assert.equal(JSON.parse(t.calls[2].body).model, "qwen/qwen-2.5");

            assert.ok(l1 && l2);
        } finally {
            resetProviderSettings();
        }
    });

    await test("a stale layer endpoint cannot redirect a provider model: the selected provider wins", async () => {
        try {
            resetProviderSettings();
            settings.set("PROVIDERS", TWO_PROVIDERS);
            settings.set("ENDPOINT_MAIN_MODEL", "p-anth/claude-opus-4-1");
            /* an endpoint left over from the old per-layer form — it must
               not pull the provider's request away from the provider */
            settings.set("ENDPOINT_MAIN_BASE_URL", "http://127.0.0.1:9/v1");

            const mainProfile = profiles.endpointFor("MAIN", null);
            const config = routedConfig(settings, mainProfile);

            assert.equal(config.roles.MAIN.provider, "anthropic", "the selected provider is used");
            assert.equal(config.roles.MAIN.baseUrl, "https://api.anthropic.com",
                "the provider entry's endpoint is kept over the stale layer endpoint");
            assert.equal(config.roles.MAIN.model, "claude-opus-4-1");

            const t = transport(chatAnswer);
            const router = new ProviderRouter({ config, transport: t });
            const answer = await router.complete(requestBody(), { role: "MAIN" });

            assert.equal(t.calls[0].url, "https://api.anthropic.com/v1/messages",
                "the request goes to the provider, not the stale layer endpoint");
            assert.equal(answer.routing.provider, "anthropic");
            assert.equal(t.calls[0].url.includes("127.0.0.1"), false, "the stale URL is never dialed");
        } finally {
            resetProviderSettings();
        }
    });

    await test("a chat pick routes even when the saved Main layer holds a bare provider-less ref", () => {
        try {
            resetProviderSettings();
            settings.set("PROVIDERS", TWO_PROVIDERS);
            /* a stale layer value: the model name itself contains slashes */
            settings.set("ENDPOINT_MAIN_MODEL", "nope_p/stealth/tinsel-alpha");

            const profile = profiles.endpointFor("MAIN", { name: "direct_chat", model: "p-oai/nope_p/stealth/tinsel-alpha" });
            assert.equal(profile.provider, "p-oai");
            assert.equal(profile.model, "nope_p/stealth/tinsel-alpha");

            const config = routedConfig(settings, profile);
            assert.equal(config.roles.MAIN.model, "nope_p/stealth/tinsel-alpha");

            /* without a pick of its own the broken layer still refuses, naming the setting */
            assert.throws(
                () => routedConfig(settings, profiles.endpointFor("MAIN", null)),
                /ENDPOINT_MAIN_MODEL: unknown provider id "nope_p"/
            );
        } finally {
            resetProviderSettings();
        }
    });

    await test("a plain layer model wins over PROVIDER_ROLES instead of going to the role's provider", async () => {
        try {
            resetProviderSettings();
            settings.set("PROVIDERS", TWO_PROVIDERS);
            settings.set("PROVIDER_ROLES", JSON.stringify({
                SUMMARY: { provider: "openai", model: "role-model", apiKey: "role-key" }
            }));
            settings.set("ENDPOINT_SUMMARY_MODEL", "plain-layer-model");
            settings.set("AGENT_BASE_URL", "http://primary.example/v1");

            const profile = profiles.endpointFor("SUMMARY", { name: "context_summariser" });
            assert.equal(profile.model, "plain-layer-model", "the layer's model is chosen");
            assert.equal(profile.model_source, "layer");

            const config = routedConfig(settings, profile);
            assert.equal(config.roles.SUMMARY.model, "plain-layer-model",
                "the layer's own model survives the role config");
            assert.equal(config.roles.SUMMARY.provider, "openai-compatible",
                "a plain layer runs on its own endpoint, not the role's other provider");

            const t = transport(chatAnswer);
            const router = new ProviderRouter({ config, transport: t });
            await router.complete(requestBody(), { role: "SUMMARY" });

            assert.equal(JSON.parse(t.calls[0].body).model, "plain-layer-model");
        } finally {
            resetProviderSettings();
        }
    });

    await test("an unconfigured L1 never rewrites a role PROVIDER_ROLES configured", async () => {
        try {
            resetProviderSettings();
            settings.set("PROVIDERS", TWO_PROVIDERS);
            settings.set("PROVIDER_ROLES", JSON.stringify({
                L1: { provider: "openai", model: "role-model", apiKey: "role-key" }
            }));
            settings.set("ENDPOINT_MAIN_MODEL", "p-anth/claude-default");

            const profile = profiles.endpointFor("L1", null);
            assert.equal(profile.model_source, "inherited:MAIN", "an empty L1 inherits MAIN's model");

            const config = routedConfig(settings, profile);
            assert.equal(config.roles.L1.model, "role-model",
                "the role's own model stands with no layer model to beat it");
            assert.equal(config.roles.L1.provider, "openai",
                "the role's own endpoint is kept");

            /* MAIN's own layer ref still routes to its provider */
            const main = routedConfig(settings, profiles.endpointFor("MAIN", null));
            assert.equal(main.roles.MAIN.model, "claude-default");
            assert.equal(main.roles.MAIN.provider, "anthropic");
        } finally {
            resetProviderSettings();
        }
    });

    await test("ENDPOINT_MAIN_FALLBACKS moves on a 429 and records routing.fallback", async () => {
        try {
            resetProviderSettings();
            settings.set("PROVIDERS", TWO_PROVIDERS);
            settings.set("ENDPOINT_MAIN_MODEL", "p-anth/claude-opus-4-1");
            settings.set("ENDPOINT_MAIN_FALLBACKS", JSON.stringify(["p-oai/gpt-4.1"]));

            const mainProfile = profiles.endpointFor("MAIN", null);
            const t = transport(req => (
                req.url.startsWith("https://api.anthropic.com")
                    ? failure(FIXTURES.providers.anthropic.errors.rate_limit)
                    : chatAnswer(req)
            ));
            const router = new ProviderRouter({ config: routedConfig(settings, mainProfile), transport: t });

            const answer = await router.complete(requestBody(), { role: "MAIN" });

            assert.equal(t.calls.length, 2, "the 429 moved to the next target");
            assert.equal(answer.routing.provider, "openai");
            assert.equal(answer.routing.fallback, true);
            assert.equal(answer.routing.attempts, 2);
        } finally {
            resetProviderSettings();
        }
    });

    await test("413 request_too_large resends once with the history shrunk, not a dead run", async () => {
        try {
            resetProviderSettings();
            settings.set("PROVIDERS", TWO_PROVIDERS);
            settings.set("ENDPOINT_MAIN_MODEL", "p-oai/gpt-4.1");

            const profile = profiles.endpointFor("MAIN", null);
            const big = "x".repeat(20000);
            const t = transport((req, n) => (
                n === 1
                    ? failure({
                        status: 413,
                        body: { error: { type: "request_too_large", message: "The request is larger than the model accepts" } }
                    })
                    : chatAnswer(req)
            ));
            const router = new ProviderRouter({ config: routedConfig(settings, profile), transport: t, sleep: async () => {} });
            const retried = [];
            const answer = await router.complete({
                model: "auto-switch",
                messages: [
                    { role: "system", content: "You are helpful." },
                    { role: "user", content: big },
                    { role: "assistant", content: "ok" },
                    { role: "tool", content: big, tool_call_id: "c1" },
                    { role: "user", content: "go" }
                ],
                temperature: 0.2
            }, { role: "MAIN", onRetry: entry => retried.push(entry) });

            assert.equal(t.calls.length, 2, "the 413 resent the same request smaller");
            assert.ok(retried.some(entry => entry.shrunk), "the shrink is announced as a retry");
            const resent = JSON.parse(t.calls[1].body);
            assert.equal(resent.messages.length, 5, "nothing is dropped");
            assert.ok(resent.messages[1].content.length < 4000, "the oversized history was cut");
            assert.match(resent.messages[1].content, /cut to fit the model's request limit/);
            assert.match(resent.messages[1].content, /^x{3000}/, "the head survives");
            assert.match(resent.messages[1].content, /x{600}$/, "the tail survives");
            assert.equal(resent.messages[4].content, "go", "the newest wording stays intact");
            assert.equal(resent.messages[0].content, "You are helpful.", "short messages are untouched");
            assert.equal(answer.routing.attempts, 2, "413 then the answer");
        } finally {
            resetProviderSettings();
        }
    });

    await test("PROVIDERS and per-layer fallbacks switch the router on; without them nothing changes", () => {
        try {
            resetProviderSettings();
            assert.equal(hasMultiProviderConfig(settings), false, "the plain endpoint needs no router");

            settings.set("PROVIDERS", TWO_PROVIDERS);
            assert.equal(hasMultiProviderConfig(settings), true);

            settings.reset("PROVIDERS");
            settings.set("ENDPOINT_MAIN_FALLBACKS", JSON.stringify(["p-oai/gpt-4.1"]));
            assert.equal(hasMultiProviderConfig(settings), true);

            settings.reset("ENDPOINT_MAIN_FALLBACKS");
            assert.equal(hasMultiProviderConfig(settings), false);

            const config = routedConfig(settings, profiles.endpointFor("MAIN", null));
            assert.equal(config.primary.provider, "openai-compatible");
            assert.deepEqual(Object.keys(config.roles), [], "no PROVIDERS, no layer roles");
        } finally {
            resetProviderSettings();
        }
    });

    await test("usage is grouped by provider / model; the totals are unchanged", () => {
        const line = extra => UsageRepository.recordOf({
            type: "request:end",
            at: 1000,
            agent: "main_agent",
            role: "MAIN",
            model: "m",
            prompt_tokens: 10,
            completion_tokens: 5,
            ...extra
        });

        const records = [
            line({ provider: "anthropic", model: "claude-x", prompt_tokens: 10, completion_tokens: 5 }),
            line({ provider: "openai", model: "gpt-4.1", prompt_tokens: 20, completion_tokens: 10 }),
            line({ provider: "anthropic", model: "claude-x", prompt_tokens: 30, completion_tokens: 15 })
        ];

        assert.ok(records.every(record => record && typeof record.provider === "string"));

        /* the input's section split rides along when the request carried one */
        const split = line({ sections: { system: 4, tools: 3, history: 2, user: 1 } });
        assert.deepEqual(split.sections, { system: 4, tools: 3, history: 2, user: 1 });
        assert.ok(!line({}).sections, "a record without a split keeps none");

        const summary = UsageRepository.summarize(records);

        assert.equal(summary.totals.requests, 3);
        assert.equal(summary.totals.prompt_tokens, 60);
        assert.equal(summary.totals.completion_tokens, 30);
        assert.equal(summary.by_provider_model.length, 2);

        const anthropic = summary.by_provider_model.find(group => group.provider === "anthropic");
        assert.equal(anthropic.provider_model, "anthropic / claude-x");
        assert.equal(anthropic.requests, 2);
        assert.equal(anthropic.prompt_tokens, 40);

        const byModelTotal = summary.by_model.reduce((sum, group) => sum + group.prompt_tokens, 0);
        assert.equal(summary.totals.prompt_tokens, byModelTotal, "the old grouping still sums to the same total");
        assert.ok(!("cost" in summary.totals), "usage keeps no price");
    });

    await test("listModels({ provider }) lists that entry and 404s an unknown id", async () => {
        ModelCatalog.clearModelCatalogCache();

        const store = { get: key => (key === "PROVIDERS" ? TWO_PROVIDERS : "") };
        let requested = null;
        const names = await ModelCatalog.listModels({
            provider: "p-oai",
            settingsStore: store,
            transport: {
                request: async options => {
                    requested = options;
                    return { status: 200, text: async () => JSON.stringify({ data: [{ id: "gpt-4.1" }] }) };
                }
            }
        });

        assert.equal(requested.url, "https://api.openai.com/v1/models");
        assert.deepEqual(names, ["gpt-4.1"]);

        await assert.rejects(
            ModelCatalog.listModels({ provider: "nope", settingsStore: store, transport: { request: async () => assert.fail("no call") } }),
            error => error.status === 404 && /unknown provider "nope"/.test(error.message)
        );
    });

    await test("the doctor prints one line per provider and never a key", async () => {
        SecretStore.set("P12_DOCTOR_KEY", "fixture-doctor-never-shown");
        SecretStore.set("P12_DOCTOR_REFUSED_KEY", "fixture-refused-never-shown");
        try {
            const list = JSON.stringify([
                { id: "p-good", type: "openai", baseUrl: "https://api.openai.com/v1", apiKey: "${secret:P12_DOCTOR_KEY}" },
                { id: "p-refused", type: "anthropic", baseUrl: "https://api.anthropic.com", apiKey: "${secret:P12_DOCTOR_REFUSED_KEY}" }
            ]);
            const store = { get: key => (key === "PROVIDERS" ? list : "") };
            const fetchImpl = async url => url.startsWith("https://api.openai.com")
                ? { ok: true, status: 200, json: async () => ({ data: [{ id: "gpt-x" }] }) }
                : { ok: false, status: 401, json: async () => ({}) };

            const checks = await providerChecks(store, { fetchImpl });

            assert.equal(checks.length, 2);
            assert.deepEqual(checks.map(item => [item.name, item.status]),
                [["provider p-good", "ok"], ["provider p-refused", "fail"]]);
            assert.match(checks[1].detail, /refused the API key \(401\)/);

            const printed = JSON.stringify(checks);
            assert.ok(!/fixture-(?:doctor|refused)-never-shown/.test(printed), "a key reached the doctor output");

            assert.deepEqual(await providerChecks({ get: () => "" }, { fetchImpl }), []);
        } finally {
            SecretStore.remove("P12_DOCTOR_KEY");
            SecretStore.remove("P12_DOCTOR_REFUSED_KEY");
        }
    });

    await test("project files cannot set PROVIDERS or any ENDPOINT_* key", () => {
        assert.equal(WorkspaceTrust.classify("PROVIDERS", settings), "locked");
        assert.equal(WorkspaceTrust.classify("ENDPOINT_L1_MODEL", settings), "locked");
        assert.equal(WorkspaceTrust.classify("ENDPOINT_MAIN_FALLBACKS", settings), "locked");
        assert.equal(WorkspaceTrust.classify("ENDPOINT_SUMMARY_TEMPERATURE", settings), "locked");

        const { allowed, blocked } = WorkspaceTrust.filterProjectSettings(
            { PROVIDERS: "[]", ENDPOINT_L2_MODEL: "p1/model", AGENT_TASK: "build" },
            { settings }
        );

        assert.deepEqual(Object.keys(allowed), ["AGENT_TASK"]);
        assert.deepEqual(blocked.map(item => item.key).sort(), ["ENDPOINT_L2_MODEL", "PROVIDERS"]);
    });

    const passed = results.filter(Boolean).length;

    console.log(`\n${passed}/${results.length} passed`);

    fs.rmSync(DATA_HOME, { recursive: true, force: true });
    fs.rmSync(TRUST_HOME, { recursive: true, force: true });

    if (passed !== results.length) process.exitCode = 1;
}


setTimeout(() => {
    console.log("  FAIL global timeout (60s) reached");
    process.exit(1);
}, 60000).unref();

main().then(
    () => setTimeout(() => process.exit(process.exitCode || 0), 100).unref(),
    error => {
        console.log(`  FAIL ${error && error.stack}`);
        process.exit(1);
    }
);
