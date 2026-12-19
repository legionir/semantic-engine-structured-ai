"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { definitionOf, coerce } = require("../../agent/config/SettingsSchema");
const { createEndpointProfiles } = require("../../agent/providers/EndpointProfiles");
const { createAgentRequestExecutor } = require("../../agent/providers/AgentRequestExecutor");
const { validateModelChain } = require("../../agent/providers/ProviderCatalog");

const key = "ENDPOINT_MAIN_MODEL_CHAIN";
const chain = ["north/reasoner", "north/vendor/fast", "west/third"];
const entries = ["north", "west"].map(id => ({ id, type: "openai-compatible", baseUrl: `https://${id}.example/v1` }));
const store = values => ({ definitionOf, get: k => values[k] ?? definitionOf(k).default, sourceOf: k => Object.hasOwn(values, k) ? "override" : "default" });

function response(status, body, stream = null) {
    const type = stream ? "text/event-stream" : "application/json";
    return { status, headers: { get: () => type }, header: name => name === "content-type" ? type : null,
        text: async () => JSON.stringify(body), json: async () => body, body: stream };
}
const error = status => response(status, { error: { message: `fixture failure ${status}` } });
const success = model => response(200, { model, choices: [{ message: { role: "assistant", content: "done" }, finish_reason: "stop" }] });

function executor({ respond, config = {} } = {}) {
    const settings = store({ PROVIDERS: JSON.stringify(entries), MODEL_STREAM: false, [key]: JSON.stringify(chain), ...config });
    const profiles = createEndpointProfiles({ settings, schemaAllowed: () => true });
    const calls = [];
    const logs = [];
    const events = [];
    const profileBuilds = [];
    const controller = new AbortController();
    let releases = 0;
    let signals = 0;
    const runtime = createAgentRequestExecutor({
        transport: { async request(req) {
            const body = JSON.parse(req.body);
            assert.match(req.url, /^https:\/\/(north|west)\.example\/v1\/chat\/completions$/);
            assert.equal(req.headers.Authorization || req.headers.authorization, undefined, "global key never carries to a named provider");
            calls.push({ url: req.url, model: body.model });
            return respond ? respond(body, controller, req) : success(body.model);
        } },
        settings,
        logs: { record: (level, group, text, fields) => logs.push({ level, group, text, ...fields }), error() {} },
        endpointFor: profiles.endpointFor,
        buildAgentRequest: ({ messages, role, endpointProfile, agentDefinition }) => {
            const candidate = endpointProfile || profiles.endpointFor(role, agentDefinition);
            profileBuilds.push(candidate.model_ref);
            return { model: candidate.model, messages };
        },
        assertRunActive() { if (controller.signal.aborted) throw new Error("cancelled"); },
        events: { emit: (type, event) => events.push({ type, ...event }) },
        createRequestSignal: () => {
            signals++;
            return { signal: controller.signal, release() { releases++; } };
        },
        isRunCancelled: () => controller.signal.aborted,
        isRetryableStatus: status => status === 429 || status >= 500,
        logLine() {},
        recordUsage: usage => usage
    });
    const send = (role = "MAIN", agentDefinition = null) => runtime.sendAgentRequest({
        messages: [{ role: "user", content: "fixture request" }], agentDefinition,
        responseFormat: null, role
    });
    return { calls, logs, events, profiles, send, profileBuilds, timers: () => ({ signals, releases }) };
}

test("only intact, unique provider/model refs; limit 10; enabled configured providers", () => {
    const def = definitionOf(key);
    const settings = store({ PROVIDERS: JSON.stringify([entries[0], { ...entries[1], enabled: false }]) });
    const ten = Array.from({ length: 10 }, (_, index) => `north/m-${index}`);
    assert.equal(coerce(def, JSON.stringify(ten)), JSON.stringify(ten));
    assert.equal(coerce(def, "[]"), "");
    for (const raw of ["{}", "[bad", "[{}]", "[\"model\"]", "[\"default/model\"]", "[\"north/m\\n\"]",
        JSON.stringify([ten[0], ten[0]]), JSON.stringify([...ten, "north/more"]), JSON.stringify(["north/https://invalid.example/m"])]) {
        assert.throws(() => coerce(def, raw), /ENDPOINT_MAIN_MODEL_CHAIN/);
    }
    assert.doesNotThrow(() => validateModelChain(settings, key, JSON.stringify(chain.slice(0, 2))));
    assert.throws(() => validateModelChain(settings, key, JSON.stringify(chain)), /enabled provider/);
    assert.throws(() => validateModelChain(settings, key, '["unconfigured/m"]'), /enabled provider/);
});

test("follows exact order on HTTP errors, builds per candidate, logs falls, and attributes the response", async () => {
    const rt = executor({ respond: body => body.model === "third" ? success(body.model) : error(body.model === "reasoner" ? 429 : 404),
        config: { AGENT_API_KEY: "fixture-global-key", ENDPOINT_MAIN_FALLBACKS: '["west/never"]' } });
    const result = await rt.send();
    assert.equal(result.model, "third");
    assert.equal(result.routing.provider_id, "west");
    assert.equal(result.routing.chain_position, 3);
    assert.equal(result.routing.fallback, true);
    assert.deepEqual(rt.profileBuilds, chain);
    assert.deepEqual(rt.calls.map(call => call.model), ["reasoner", "vendor/fast", "third"]);
    assert.deepEqual(rt.events.filter(row => row.type === "request:end").map(({ outcome, provider }) => ({ outcome, provider })),
        [{ outcome: "http 429", provider: "north" }, { outcome: "http 404", provider: "north" }, { outcome: "answered", provider: "west" }]);
    assert.deepEqual(rt.logs.filter(row => row.level === "warn").map(row => [row.from, row.to, row.status]),
        [[chain[0], chain[1], 429], [chain[1], chain[2], 404]]);
    assert.deepEqual(rt.timers(), { signals: 1, releases: 1 });
});

test("returns the final provider failure and never appends older fallbacks", async () => {
    const rt = executor({ respond: () => error(503), config: { PROVIDER_FALLBACKS: '["openai:never"]' } });
    await assert.rejects(rt.send(), { status: 503, retryable: false });
    assert.equal(rt.calls.length, 3);
    assert.equal(rt.logs.filter(row => row.level === "warn").length, 2);
});

test("layers are independent; empty chains and explicit model overrides retain earlier precedence", async () => {
    const rt = executor({ config: { ENDPOINT_MAIN_MODEL: "west/old-main", ENDPOINT_L1_MODEL_CHAIN: '["west/l1"]', ENDPOINT_L2_MODEL_CHAIN: "[]" } });
    assert.equal((await rt.send("L1")).model, "l1");
    assert.equal((await rt.send("L2")).model, "old-main");
    assert.equal((await rt.send("MAIN", { name: "agent", model: "north/explicit" })).model, "explicit");
    rt.profiles.setModelOverride("west/session");
    assert.equal((await rt.send("MAIN")).model, "session");
    assert.equal(rt.profiles.roleForDepth(8), "L3");
    const empty = executor({ config: { [key]: "[]", ENDPOINT_MAIN_MODEL: "north/old" } });
    assert.equal((await empty.send()).model, "old");
    const inherited = executor();
    assert.equal((await inherited.send("SUMMARY")).model, "reasoner");
    assert.equal(inherited.profiles.endpointFor("SUMMARY", null).model_chain.length, 1);
});

test("a disabled first target is logged and bypassed without contacting it", async () => {
    const rt = executor({ config: { PROVIDERS: JSON.stringify([{ ...entries[0], enabled: false }, entries[1]]), [key]: '["north/reasoner","west/third"]' } });
    assert.equal((await rt.send()).model, "third");
    assert.deepEqual(rt.calls.map(call => call.model), ["third"]);
    assert.ok(rt.logs.some(row => row.code === "provider_disabled"));
});

test("cancellation or an expired total deadline does not send to another provider", async () => {
    const rt = executor({ respond: (_, controller) => { controller.abort(); return error(500); } });
    await assert.rejects(rt.send());
    assert.equal(rt.calls.length, 1);
    assert.deepEqual(rt.timers(), { signals: 1, releases: 1 });
});

test("a failed stream never starts another provider after visible output", async () => {
    const rt = executor({ config: { MODEL_STREAM: true }, respond: () => response(200, null, [
        'data: {"choices":[{"index":0,"delta":{"content":"partial"}}]}\n\n',
        'data: {"error":{"type":"server_error","message":"fixture stream failure"}}\n\n'
    ]) });
    await assert.rejects(rt.send(), /fixture stream failure/);
    assert.equal(rt.calls.length, 1);
    assert.equal(rt.logs.filter(row => row.level === "warn").length, 0);
});


test("a first-token watchdog expiry moves on while the request deadline still has time", async () => {
    const rt = executor({ config: { MODEL_STREAM: true, MODEL_FIRST_TOKEN_TIMEOUT_MS: 15, [key]: '["north/reasoner","west/third"]' },
        respond: (body, _controller, { signal }) => {
            if (body.model === "third") return response(200, null, [
                'data: {"model":"third","choices":[{"index":0,"delta":{"content":"done"},"finish_reason":"stop"}]}\n\n',
                'data: [DONE]\n\n'
            ]);
            return new Promise((resolve, reject) => {
                const keepAlive = setTimeout(() => reject(new Error("watchdog never aborted")), 800);
                signal.addEventListener("abort", () => {
                    clearTimeout(keepAlive);
                    reject(signal.reason);
                }, { once: true });
            });
        } });
    assert.equal((await rt.send()).model, "third");
    assert.deepEqual(rt.calls.map(call => call.model), ["reasoner", "third"]);
    assert.ok(rt.logs.some(row => row.code === "first_token_timeout"));
});
