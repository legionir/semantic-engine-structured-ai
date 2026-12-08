"use strict";

/*
|--------------------------------------------------------------------------
| Per-provider tuning in PROVIDERS (RT-17 / RT-04 / RT-09)
|--------------------------------------------------------------------------
|
|   - maxTokens, idleTimeoutMs and streamUsage are validated and reach
|     the provider spec
|   - maxTokens caps MAX_RESPONSE_TOKENS on the wire (RT-04)
|   - streamUsage auto/on/off decides stream_options.include_usage on
|     the routed leg (RT-17)
|   - idleTimeoutMs replaces MODEL_IDLE_TIMEOUT_MS for that endpoint (RT-09)
|--------------------------------------------------------------------------
*/

const assert = require("assert");
const path = require("path");
const test = require("node:test");

const REPO = path.resolve(__dirname, "..", "..");
const { definitionOf } = require(path.join(REPO, "agent", "config", "SettingsSchema"));
const ProviderCatalog = require(path.join(REPO, "agent", "providers", "ProviderCatalog"));
const { createEndpointProfiles } = require(path.join(REPO, "agent", "providers", "EndpointProfiles"));
const { createAgentRequestExecutor } = require(path.join(REPO, "agent", "providers", "AgentRequestExecutor"));
const { createRateLimiter } = require(path.join(REPO, "agent", "providers", "RateLimiter"));
const { OpenAICompatibleProvider } = require(path.join(REPO, "agent", "providers", "OpenAIChatProvider"));
const { StreamWatchdog } = require(path.join(REPO, "agent", "providers", "ChatStream"));

const OK_BODY = JSON.stringify({
    choices: [{ message: { role: "assistant", content: "done" }, finish_reason: "stop" }]
});


function store(values = {}) {
    return {
        get: key => (Object.prototype.hasOwnProperty.call(values, key) ? values[key] : definitionOf(key).default),
        sourceOf: key => (Object.prototype.hasOwnProperty.call(values, key) ? "override" : "default")
    };
}


function providers(extra) {
    return JSON.stringify([{ id: "gw", type: "openai-compatible", baseUrl: "https://gw.example/v1", apiKey: "", ...extra }]);
}


/* an executor whose transport records each body and answers with `respond` */
function executorFor(values, sent, respond) {
    const settings = store({ MODEL_STREAM: false, MAX_REQUEST_RETRIES: 0, ...values });
    const profiles = createEndpointProfiles({ settings, schemaAllowed: () => true });
    return createAgentRequestExecutor({
        transport: {
            async request(req) {
                sent.push({ url: req.url, body: JSON.parse(req.body) });
                return respond ? respond(req) : {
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
        buildAgentRequest: ({ messages, role }) => ({
            model: profiles.endpointFor(role, null).model,
            messages,
            max_tokens: settings.get("MAX_RESPONSE_TOKENS")
        }),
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


function send(executor) {
    return executor.sendAgentRequest({
        messages: [{ role: "user", content: "hi" }],
        agentDefinition: { name: "main" },
        responseFormat: null,
        role: "MAIN",
        scope: "main"
    });
}


test("PROVIDERS validates maxTokens, idleTimeoutMs and streamUsage", () => {
    const [entry] = ProviderCatalog.parse(providers({ maxTokens: 8192, idleTimeoutMs: 240000, streamUsage: "on" }));
    assert.equal(entry.maxTokens, 8192);
    assert.equal(entry.idleTimeoutMs, 240000);
    assert.equal(entry.streamUsage, "on");

    assert.throws(() => ProviderCatalog.parse(providers({ maxTokens: -1 })), /maxTokens must be a positive whole number/);
    assert.throws(() => ProviderCatalog.parse(providers({ maxTokens: "8k" })), /maxTokens must be a positive whole number/);
    assert.throws(() => ProviderCatalog.parse(providers({ idleTimeoutMs: 1.5 })), /idleTimeoutMs must be a positive whole number/);
    assert.throws(() => ProviderCatalog.parse(providers({ streamUsage: "yes" })), /streamUsage must be one of on, off, auto/);

    const [plain] = ProviderCatalog.parse(providers({}));
    assert.ok(!("maxTokens" in plain) && !("idleTimeoutMs" in plain) && !("streamUsage" in plain));
});


test("streamUsage: auto sends include_usage to known hosts only; on and off are explicit", () => {
    const spec = extra => ProviderCatalog.rawSpecFor(ProviderCatalog.parse(providers(extra))[0], "m", null);

    assert.equal(spec({}).streamUsage, undefined, "unknown host, auto: adapter default (off)");
    assert.equal(spec({ baseUrl: "https://openrouter.ai/api/v1" }).streamUsage, true);
    assert.equal(spec({ baseUrl: "https://api.deepseek.com/v1", streamUsage: "auto" }).streamUsage, true);
    assert.equal(spec({ baseUrl: "https://openrouter.ai/api/v1", streamUsage: "off" }).streamUsage, false);
    assert.equal(spec({ streamUsage: "on" }).streamUsage, true);
    assert.equal(spec({ maxTokens: 4096, idleTimeoutMs: 5000 }).maxTokens, 4096);
    assert.equal(spec({ maxTokens: 4096, idleTimeoutMs: 5000 }).idleTimeoutMs, 5000);

    const body = streamUsage => new OpenAICompatibleProvider({ baseUrl: "https://gw.example/v1", model: "m", streamUsage })
        .body({ model: "m", messages: [{ role: "user", content: "x" }] }, true);
    assert.deepEqual(body(true).stream_options, { include_usage: true });
    assert.equal(body(undefined).stream_options, undefined);
    assert.equal(body(false).stream_options, undefined);
});


test("RT-04: an entry's maxTokens caps MAX_RESPONSE_TOKENS on the routed wire", async () => {
    const sent = [];
    await send(executorFor({
        PROVIDERS: providers({ maxTokens: 4096 }),
        ENDPOINT_MAIN_MODEL: "gw/small-output",
        MAX_RESPONSE_TOKENS: 32768
    }, sent));
    assert.equal(sent.length, 1);
    assert.equal(sent[0].body.max_tokens, 4096);

    /* a lower global ceiling still wins */
    const lower = [];
    await send(executorFor({
        PROVIDERS: providers({ maxTokens: 4096 }),
        ENDPOINT_MAIN_MODEL: "gw/small-output",
        MAX_RESPONSE_TOKENS: 1000
    }, lower));
    assert.equal(lower[0].body.max_tokens, 1000);

    /* no global ceiling: the request still names the endpoint's */
    const none = [];
    await send(executorFor({
        PROVIDERS: providers({ maxTokens: 4096 }),
        ENDPOINT_MAIN_MODEL: "gw/small-output",
        MAX_RESPONSE_TOKENS: 0
    }, none));
    assert.equal(none[0].body.max_tokens, 4096);
});


test("RT-17: streamUsage on sends include_usage on the routed streamed leg", async () => {
    const sse = [
        `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: "done" }, finish_reason: "stop" }] })}\n\n`,
        "data: [DONE]\n\n"
    ];
    const streamed = () => ({
        status: 200,
        headers: { get: () => "text/event-stream" },
        header: () => null,
        body: (async function* chunks() { for (const line of sse) yield Buffer.from(line); })()
    });

    const on = [];
    await send(executorFor({ MODEL_STREAM: true, PROVIDERS: providers({ streamUsage: "on" }), ENDPOINT_MAIN_MODEL: "gw/m" }, on, streamed));
    assert.equal(on[0].body.stream, true);
    assert.deepEqual(on[0].body.stream_options, { include_usage: true });

    const auto = [];
    await send(executorFor({ MODEL_STREAM: true, PROVIDERS: providers({}), ENDPOINT_MAIN_MODEL: "gw/m" }, auto, streamed));
    assert.equal(auto[0].body.stream, true);
    assert.equal(auto[0].body.stream_options, undefined, "auto on an unknown gateway stays off");
});


test("RT-09: idleTimeoutMs replaces MODEL_IDLE_TIMEOUT_MS for the attempt that goes to the entry", async () => {
    const watchdog = new StreamWatchdog({ firstTokenMs: 1000, idleMs: 120000, deferStart: true });
    assert.equal(watchdog.idleMs, 120000);
    watchdog.useIdle(5000);
    assert.equal(watchdog.idleMs, 5000);
    watchdog.useIdle(undefined);
    assert.equal(watchdog.idleMs, 120000, "an attempt without its own value goes back to the global one");
    watchdog.stop();

    /* end to end: one chunk, then silence longer than the entry's 100 ms
       but far shorter than the global two minutes */
    const stalled = req => ({
        status: 200,
        headers: { get: () => "text/event-stream" },
        header: () => null,
        body: (async function* chunks() {
            yield Buffer.from(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: "par" } }] })}\n\n`);
            await new Promise((resolve, reject) => {
                const signal = req.signal;
                if (signal) signal.addEventListener("abort", () => reject(signal.reason || new Error("aborted")), { once: true });
            });
        })()
    });

    /* the watchdog's timer is unref'd: hold the loop open while it runs */
    const keepAlive = setInterval(() => {}, 1000);
    const sent = [];
    await assert.rejects(
        send(executorFor({
            MODEL_STREAM: true,
            MODEL_IDLE_TIMEOUT_MS: 120000,
            PROVIDERS: providers({ idleTimeoutMs: 100 }),
            ENDPOINT_MAIN_MODEL: "gw/slow"
        }, sent, stalled)),
        /stopped sending for 100 ms/
    ).finally(() => clearInterval(keepAlive));
    assert.equal(sent.length, 1);
});
