"use strict";

/*
|--------------------------------------------------------------------------
| Client-side provider rate limiter (RT-21)
|--------------------------------------------------------------------------
|
|   - disabled when rpm <= 0: acquire resolves immediately
|   - sliding window: at most rpm starts per 60 s per endpoint
|   - even spacing between starts, so bursts cannot front-run the limit
|   - a 429's Retry-After blocks the endpoint on top of the window
|   - the request executor waits for a slot when PROVIDER_RPM is set
|--------------------------------------------------------------------------
*/

const assert = require("assert");
const path = require("path");

const REPO = path.resolve(__dirname, "..", "..");

const results = [];


async function test(name, fn) {

    try {
        await fn();
        results.push({ name, ok: true });
        console.log(`  ok   ${name}`);
    } catch (error) {
        results.push({ name, ok: false, error });
        console.log(`  FAIL ${name}`);
        console.log(`       ${error.stack}`);
    }
}


function fakeClock() {

    const state = { at: 1000, sleeps: [] };

    return {
        now: () => state.at,
        sleep: ms => {
            state.sleeps.push(ms);
            state.at += ms;
            return Promise.resolve();
        },
        state
    };
}


async function main() {

    const { createRateLimiter } = require(path.join(REPO, "agent", "providers", "RateLimiter"));

    const OK_BODY = JSON.stringify({
        choices: [{ message: { role: "assistant", content: "fine" }, finish_reason: "stop" }]
    });

    await test("rpm <= 0 disables the gate entirely", async () => {

        const limiter = createRateLimiter();

        await limiter.acquire("ep", 0);
        await limiter.acquire("ep", -5);
        await limiter.acquire("ep", NaN);
        limiter.defer("ep", 60000);
        await limiter.acquire("ep", 0);
    });

    await test("the first start is immediate, the next waits one spacing slot", async () => {

        const clock = fakeClock();
        const limiter = createRateLimiter(clock);

        await limiter.acquire("ep", 4);
        await limiter.acquire("ep", 4);
        await limiter.acquire("ep", 4);
        await limiter.acquire("ep", 4);

        assert.equal(clock.state.sleeps.length, 3, "one spacing slot between starts at rpm=4");
        assert.ok(clock.state.sleeps.every(ms => ms >= 15000 && ms <= 15001), `spacing slots: ${clock.state.sleeps}`);
    });

    await test("the window admits at most rpm starts per minute", async () => {

        const clock = fakeClock();
        const limiter = createRateLimiter(clock);

        for (let i = 0; i < 3; i++) {
            await limiter.acquire("ep", 3);
        }

        await limiter.acquire("ep", 3);

        assert.equal(clock.state.sleeps.length > 0, true, "the 4th start had to wait");
        assert.equal(clock.state.at - 1000 >= 60000, true, "the wait reached past the first minute");
    });

    await test("starts are spaced 60000/rpm apart, not bursty", async () => {

        const clock = fakeClock();
        const limiter = createRateLimiter(clock);

        await limiter.acquire("ep", 6);
        await limiter.acquire("ep", 6);

        assert.ok(
            clock.state.at - 1000 >= 10000 && clock.state.at - 1000 <= 10001,
            "the second start waited one 60000/6 slot"
        );
    });

    await test("each endpoint has its own window", async () => {

        const clock = fakeClock();
        const limiter = createRateLimiter(clock);

        await limiter.acquire("ep-a", 1);
        await limiter.acquire("ep-b", 1);

        assert.deepEqual(clock.state.sleeps, [], "a second endpoint is not throttled by the first");
    });

    await test("Retry-After from a 429 blocks the endpoint", async () => {

        const clock = fakeClock();
        const limiter = createRateLimiter(clock);

        await limiter.acquire("ep", 100);
        limiter.defer("ep", 30000);
        await limiter.acquire("ep", 100);

        assert.ok(
            clock.state.at - 1000 >= 30000 && clock.state.at - 1000 <= 30001,
            "the next start waited out the Retry-After"
        );

        /* a longer Retry-After wins over an earlier one */
        limiter.defer("ep", 10000);
        limiter.defer("ep", 45000);
        await limiter.acquire("ep", 100);

        assert.ok(
            clock.state.at - 1000 >= 75000 && clock.state.at - 1000 <= 75002,
            "the longer Retry-After set the block"
        );
    });

    await test("defer without a usable Retry-After adds no block", async () => {

        const clock = fakeClock();
        const limiter = createRateLimiter(clock);

        await limiter.acquire("ep", 60000);
        limiter.defer("ep", NaN);
        limiter.defer("ep", 0);
        limiter.defer("ep", -100);
        await limiter.acquire("ep", 60000);

        assert.ok(clock.state.at - 1000 < 1000, `only the 1 ms spacing slot passed: ${clock.state.at - 1000}`);
    });

    await test("the request executor waits for a slot when PROVIDER_RPM is set", async () => {

        const clock = fakeClock();
        const injected = createRateLimiter(clock);

        const { createAgentRequestExecutor } = require(path.join(REPO, "agent", "providers", "AgentRequestExecutor"));

        const sent = [];
        const transport = {
            async request({ url, body }) {
                sent.push({ url, body: JSON.parse(body) });
                return { status: 200, header: () => null, text: async () => OK_BODY, body: null };
            }
        };

        const executor = createAgentRequestExecutor({
            transport,
            settings: { get: key => (key === "PROVIDER_RPM" ? 1 : 0) },
            logs: { record() {}, error() {} },
            endpointFor: () => ({ endpoint: "https://provider.example/v1/chat", model: "m", api_key: "k" }),
            buildAgentRequest: () => ({ messages: [] }),
            assertRunActive() {},
            events: { emit() {} },
            createRequestSignal: () => ({ signal: undefined, reason: null, release() {} }),
            isRunCancelled: () => false,
            isRetryableStatus: () => true,
            logLine() {},
            limiter: injected
        });

        await executor.sendAgentRequest({
            agentDefinition: { name: "a" },
            messages: [],
            tools: [],
            responseFormat: null,
            timeoutMs: 1000,
            role: "MAIN"
        });

        await executor.sendAgentRequest({
            agentDefinition: { name: "a" },
            messages: [],
            tools: [],
            responseFormat: null,
            timeoutMs: 1000,
            role: "MAIN"
        });

        assert.equal(sent.length, 2);
        assert.equal(clock.state.sleeps.length, 1, "the second request waited one minute-slot at rpm=1");
    });

    await test("without PROVIDER_RPM the executor does not wait", async () => {

        const clock = fakeClock();
        const injected = createRateLimiter(clock);

        const { createAgentRequestExecutor } = require(path.join(REPO, "agent", "providers", "AgentRequestExecutor"));

        const sent = [];
        const transport = {
            async request({ url, body }) {
                sent.push({ url, body: JSON.parse(body) });
                return { status: 200, header: () => null, text: async () => OK_BODY, body: null };
            }
        };

        const executor = createAgentRequestExecutor({
            transport,
            settings: { get: () => 0 },
            logs: { record() {}, error() {} },
            endpointFor: () => ({ endpoint: "https://provider.example/v1/chat", model: "m", api_key: "k" }),
            buildAgentRequest: () => ({ messages: [] }),
            assertRunActive() {},
            events: { emit() {} },
            createRequestSignal: () => ({ signal: undefined, reason: null, release() {} }),
            isRunCancelled: () => false,
            isRetryableStatus: () => true,
            logLine() {},
            limiter: injected
        });

        for (let i = 0; i < 3; i++) {

            await executor.sendAgentRequest({
                agentDefinition: { name: "a" },
                messages: [],
                tools: [],
                responseFormat: null,
                timeoutMs: 1000,
                role: "MAIN"
            });
        }

        assert.equal(sent.length, 3);
        assert.deepEqual(clock.state.sleeps, []);
    });

    /* no default model exists: an empty profile must be refused before
       anything is sent, naming the layer to configure */
    await test("a role without a model is refused before anything is sent", async () => {

        const { createAgentRequestExecutor } = require(path.join(REPO, "agent", "providers", "AgentRequestExecutor"));

        const sent = [];
        const logged = [];
        const transport = {
            async request({ url, body }) {
                sent.push({ url, body: JSON.parse(body) });
                return { status: 200, header: () => null, text: async () => OK_BODY, body: null };
            }
        };

        const executor = createAgentRequestExecutor({
            transport,
            settings: { get: () => 0 },
            logs: { record() {}, error() {} },
            endpointFor: role => ({ endpoint: "https://provider.example/v1/chat", model: "", api_key: "k", role }),
            buildAgentRequest: () => ({ messages: [] }),
            assertRunActive() {},
            events: { emit() {} },
            createRequestSignal: () => ({ signal: undefined, reason: null, release() {} }),
            isRunCancelled: () => false,
            isRetryableStatus: () => true,
            logLine: (scope, message) => logged.push(message),
            limiter: createRateLimiter(fakeClock())
        });

        await assert.rejects(
            executor.sendAgentRequest({
                agentDefinition: { name: "a" },
                messages: [],
                tools: [],
                responseFormat: null,
                timeoutMs: 1000,
                role: "L2"
            }),
            /No model is configured for role L2.*ENDPOINT_L2_MODEL/s
        );

        assert.equal(sent.length, 0, "nothing reached the transport");
        assert.equal(logged.length, 1, "the refusal is logged once");
    });

    await test("a 429 with Retry-After defers the endpoint in the direct path", async () => {

        const clock = fakeClock();
        const injected = createRateLimiter(clock);

        const { createAgentRequestExecutor } = require(path.join(REPO, "agent", "providers", "AgentRequestExecutor"));

        const transport = {
            async request() {
                return { status: 429, header: name => (name === "retry-after" ? "30" : null), text: async () => JSON.stringify({ error: { message: "slow down" } }), body: null };
            }
        };

        const executor = createAgentRequestExecutor({
            transport,
            settings: { get: key => (key === "PROVIDER_RPM" ? 100 : 0) },
            logs: { record() {}, error() {} },
            endpointFor: () => ({ endpoint: "https://provider.example/v1/chat", model: "m", api_key: "k" }),
            buildAgentRequest: () => ({ messages: [] }),
            assertRunActive() {},
            events: { emit() {} },
            createRequestSignal: () => ({ signal: undefined, reason: null, release() {} }),
            isRetryableStatus: () => true,
            isRunCancelled: () => false,
            logLine() {},
            limiter: injected
        });

        await assert.rejects(
            executor.sendAgentRequest({
                agentDefinition: { name: "a" },
                messages: [],
                tools: [],
                responseFormat: null,
                timeoutMs: 1000,
                role: "MAIN"
            }),
            /API Error 429/
        );

        /* the recorded block is visible to a fresh acquire on the
           provider's own key (provider|endpoint): it must wait 30 s */
        await injected.acquire("unknown|https://provider.example/v1/chat", 100);
        assert.ok(
            clock.state.at - 1000 >= 30000 && clock.state.at - 1000 <= 30001,
            "the Retry-After deferred the endpoint by 30 s"
        );
    });

    await test("waiters on one endpoint are served first-in first-out", async () => {

        /* a manual clock: sleeps resolve only when the test advances time */
        let at = 0;
        const sleepers = [];
        const limiter = createRateLimiter({
            now: () => at,
            sleep: ms => new Promise(resolve => sleepers.push({ until: at + ms, resolve }))
        });
        const advance = async ms => {
            at += ms;
            for (const sleeper of sleepers.splice(0)) {
                if (sleeper.until <= at) sleeper.resolve(); else sleepers.push(sleeper);
            }
            for (let i = 0; i < 5; i++) await Promise.resolve();
        };

        const order = [];
        await limiter.acquire("ep", 60);
        const waits = ["a", "b", "c"].map(name => limiter.acquire("ep", 60).then(() => order.push(name)));
        assert.equal(limiter.pending("ep"), 3, "three requests queue for the endpoint");

        for (let i = 0; i < 10 && order.length < 3; i++) await advance(1001);
        await Promise.all(waits);

        assert.deepEqual(order, ["a", "b", "c"], "served in arrival order");
        assert.equal(limiter.pending("ep"), 0);
    });

    await test("a limiter wait is cancelled by its AbortSignal and the queue moves on", async () => {

        let at = 0;
        const sleepers = [];
        const limiter = createRateLimiter({
            now: () => at,
            sleep: ms => new Promise(resolve => sleepers.push({ until: at + ms, resolve }))
        });

        await limiter.acquire("ep", 1);
        const controller = new AbortController();
        const cancelled = limiter.acquire("ep", 1, { signal: controller.signal });
        const next = limiter.acquire("ep", 1);

        controller.abort(new Error("run cancelled"));
        await assert.rejects(cancelled, error => error.name === "AbortError" && /rate-limit wait cancelled/.test(error.message));

        /* the cancelled waiter left: the next one gets the slot once the window opens */
        at += 60001;
        for (const sleeper of sleepers.splice(0)) sleeper.resolve();
        for (let i = 0; i < 10; i++) await Promise.resolve();
        for (const sleeper of sleepers.splice(0)) { at = Math.max(at, sleeper.until); sleeper.resolve(); }
        await next;

        /* an already-aborted signal never waits */
        const done = new AbortController();
        done.abort();
        await assert.rejects(limiter.acquire("ep", 1, { signal: done.signal }), /cancelled/);
    });

    await test("the executor keys the limiter per provider endpoint and passes the run's signal", async () => {

        const { createAgentRequestExecutor } = require(path.join(REPO, "agent", "providers", "AgentRequestExecutor"));
        const keys = [];
        const signals = [];
        const limiter = {
            async acquire(key, rpm, options) { keys.push(key); signals.push(options && options.signal); },
            defer() {}
        };
        const run = new AbortController();
        const profiles = {
            MAIN: { endpoint: "https://a.example/v1/chat/completions", model: "m", provider: "pa", role: "MAIN" },
            SUMMARY: { endpoint: "https://numes.example/v1/chat/completions", model: "deepseek/x", provider: "numes", role: "SUMMARY" }
        };
        const executor = createAgentRequestExecutor({
            transport: { async request() { return { status: 200, header: () => null, text: async () => OK_BODY, body: null }; } },
            settings: { get: key => (key === "PROVIDER_RPM" ? 5 : 0) },
            logs: { record() {}, error() {} },
            endpointFor: role => profiles[role],
            buildAgentRequest: () => ({ messages: [] }),
            assertRunActive() {},
            events: { emit() {} },
            createRequestSignal: () => ({ signal: undefined, reason: null, release() {} }),
            isRunCancelled: () => false,
            isRetryableStatus: () => true,
            logLine() {},
            runSignal: () => run.signal,
            limiter
        });

        for (const role of ["MAIN", "SUMMARY"]) {
            await executor.sendAgentRequest({ agentDefinition: { name: "a" }, messages: [], tools: [], responseFormat: null, timeoutMs: 1000, role });
        }

        assert.deepEqual(keys, ["pa|https://a.example/v1/chat/completions", "numes|https://numes.example/v1/chat/completions"]);
        assert.ok(!keys.some(key => key.includes("invalid endpoint")), "never the shared placeholder key");
        assert.ok(signals.every(signal => signal === run.signal), "the run's signal reaches the limiter");
    });

    await test("a cancelled run stops waiting for a slot with a non-retryable abort", async () => {

        const { createAgentRequestExecutor } = require(path.join(REPO, "agent", "providers", "AgentRequestExecutor"));
        const limiter = createRateLimiter({ now: () => 0, sleep: () => new Promise(() => {}) });
        await limiter.acquire("pa|https://a.example/v1/chat/completions", 1);
        const run = new AbortController();
        let sent = 0;
        const executor = createAgentRequestExecutor({
            transport: { async request() { sent++; return { status: 200, header: () => null, text: async () => OK_BODY, body: null }; } },
            settings: { get: key => (key === "PROVIDER_RPM" ? 1 : 0) },
            logs: { record() {}, error() {} },
            endpointFor: () => ({ endpoint: "https://a.example/v1/chat/completions", model: "m", provider: "pa" }),
            buildAgentRequest: () => ({ messages: [] }),
            assertRunActive() {},
            events: { emit() {} },
            createRequestSignal: () => ({ signal: undefined, reason: null, release() {} }),
            isRunCancelled: () => true,
            isRetryableStatus: () => true,
            logLine() {},
            runSignal: () => run.signal,
            limiter
        });

        const pending = executor.sendAgentRequest({ agentDefinition: { name: "a" }, messages: [], tools: [], responseFormat: null, timeoutMs: 1000, role: "MAIN" });
        setTimeout(() => run.abort(), 5);
        await assert.rejects(pending, error => error.retryable === false && /rate-limit slot/.test(error.message));
        assert.equal(sent, 0, "nothing was sent");
    });

    await test("a profile without an endpoint is refused (code no_endpoint, role and provider named), nothing is POSTed", async () => {

        const { createAgentRequestExecutor } = require(path.join(REPO, "agent", "providers", "AgentRequestExecutor"));
        const sent = [];
        const errors = [];
        const make = profile => createAgentRequestExecutor({
            transport: { async request(req) { sent.push(req); return { status: 200, header: () => null, text: async () => OK_BODY, body: null }; } },
            settings: { get: () => 0 },
            logs: { record() {}, error: (area, message, context) => errors.push({ message, context }) },
            endpointFor: () => profile,
            buildAgentRequest: () => ({ messages: [] }),
            assertRunActive() {},
            events: { emit() {} },
            createRequestSignal: () => ({ signal: undefined, reason: null, release() {} }),
            isRunCancelled: () => false,
            isRetryableStatus: () => true,
            logLine() {},
            limiter: createRateLimiter(fakeClock())
        });

        const resolved = make({
            role: "SUMMARY", endpoint: "", model: "deepseek/x", model_source: "layer", provider: "numes",
            endpoint_error: { code: "unknown_provider", message: "Role SUMMARY (model \"numes/deepseek/x\"): unknown provider id \"numes\"" }
        });
        await assert.rejects(
            resolved.sendAgentRequest({ agentDefinition: null, messages: [], tools: [], responseFormat: null, timeoutMs: 1000, role: "SUMMARY" }),
            error => error.code === "unknown_provider" && /SUMMARY/.test(error.message) && /numes/.test(error.message) && error.retryable === false
        );

        const bare = make({ role: "MAIN", endpoint: "/chat/completions", model: "m", model_source: "layer", provider: "openai-compatible" });
        await assert.rejects(
            bare.sendAgentRequest({ agentDefinition: null, messages: [], tools: [], responseFormat: null, timeoutMs: 1000, role: "MAIN" }),
            error => error.code === "no_endpoint" && error.no_endpoint === true && /role MAIN/.test(error.message) && /openai-compatible/.test(error.message)
        );

        assert.equal(sent.length, 0, "no POST to a bare /chat/completions");
        assert.equal(errors[0].context.model_source, "layer");
        assert.equal(errors[0].context.provider, "numes");
    });

    await test("request errors name the provider and model_source", async () => {

        const { createAgentRequestExecutor } = require(path.join(REPO, "agent", "providers", "AgentRequestExecutor"));
        const errors = [];
        const executor = createAgentRequestExecutor({
            transport: { async request() { return { status: 500, header: () => null, text: async () => "{}", body: null }; } },
            settings: { get: () => 0 },
            logs: { record() {}, error: (area, message, context) => errors.push({ message, context }) },
            endpointFor: () => ({ endpoint: "https://numes.example/v1/chat/completions", model: "deepseek/x", provider: "numes", provider_id: "numes", model_source: "inherited:MAIN" }),
            buildAgentRequest: () => ({ messages: [] }),
            assertRunActive() {},
            events: { emit() {} },
            createRequestSignal: () => ({ signal: undefined, reason: null, release() {} }),
            isRunCancelled: () => false,
            isRetryableStatus: () => false,
            logLine() {},
            limiter: createRateLimiter(fakeClock())
        });

        await assert.rejects(executor.sendAgentRequest({ agentDefinition: null, messages: [], tools: [], responseFormat: null, timeoutMs: 1000, role: "SUMMARY" }), /API Error 500/);
        assert.match(errors[0].message, /numes, deepseek\/x, model_source inherited:MAIN/);
        assert.equal(errors[0].context.provider, "numes");
        assert.equal(errors[0].context.model_source, "inherited:MAIN");
        assert.equal(errors[0].context.endpoint, "https://numes.example/v1/chat/completions");
    });

    let failed = 0;

    for (const item of results) {
        if (!item.ok) failed++;
    }

    console.log(`\n  ${results.length - failed}/${results.length} passed`);
    process.exit(failed > 0 ? 1 : 0);
}


main().catch(error => {
    console.error(error);
    process.exit(1);
});
