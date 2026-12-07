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
    const { createRateLimitPolicy } = require(path.join(REPO, "agent", "providers", "RateLimitPolicy"));
    const { ProviderRouter } = require(path.join(REPO, "agent", "providers", "ProviderRouter"));
    const { ProviderError } = require(path.join(REPO, "agent", "providers", "ProviderError"));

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

    await test("the limiter reports when a request enters the rate queue", async () => {

        const clock = fakeClock();
        const limiter = createRateLimiter(clock);
        const waits = [];

        await limiter.acquire("ep", 1, waitMs => waits.push(waitMs));
        await limiter.acquire("ep", 1, waitMs => waits.push(waitMs));

        assert.equal(waits.length, 1);
        assert.ok(waits[0] >= 60000);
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

    await test("queued rate-limit waits abort with the request signal", async () => {

        const controller = new AbortController();
        let releaseSleep;
        const limiter = createRateLimiter({
            now: () => 1000,
            sleep: () => new Promise(resolve => { releaseSleep = resolve; })
        });

        await limiter.acquire("cancelled", 1);
        const waiting = limiter.acquire("cancelled", 1, null, { signal: controller.signal });
        controller.abort();

        await assert.rejects(waiting, error => error.code === "aborted");
        releaseSleep();
    });

    await test("routed provider attempts use the actual primary and fallback host buckets", async () => {

        const acquired = [];
        const deferred = [];
        const settings = {
            get(key) {
                if (key === "ENDPOINT_L1_RPM") return 0;
                if (key === "PROVIDER_RPM_OVERRIDES") {
                    return JSON.stringify({ "primary.example": 1, "fallback.example": 2 });
                }
                if (key === "PROVIDER_RPM") return 0;
                return 0;
            }
        };
        const policy = createRateLimitPolicy({
            settings,
            events: { emit() {} },
            logLine() {}
        }, {
            acquire(key, rpm) { acquired.push([key, rpm]); },
            defer(key, ms) { deferred.push([key, ms]); }
        });

        const primary = {
            provider: "openai-compatible",
            baseUrl: "https://primary.example/v1",
            model: "m",
            apiKey: "k",
            origin: "primary"
        };
        const fallback = {
            provider: "openai-compatible",
            baseUrl: "https://fallback.example/v1",
            model: "m",
            apiKey: "k",
            origin: "fallback"
        };
        const router = new ProviderRouter({
            config: {
                primary,
                roles: { default: primary },
                fallbacks: [fallback],
                retry: { maxRetries: 0 }
            },
            transport: {}
        });

        await assert.rejects(router.complete({ model: "m", messages: [] }, {
            role: "L1",
            beforeAttempt: async spec => {
                await policy.respect({ model: "m", endpoint: spec.baseUrl }, "L1", "agent");
                if (spec.origin === "primary") {
                    throw new ProviderError("primary is rate limited", {
                        provider: spec.provider,
                        status: 429,
                        retryAfterMs: 5000,
                        retryable: true
                    });
                }
                throw new ProviderError("stop after fallback check", {
                    provider: spec.provider,
                    code: "aborted",
                    retryable: false
                });
            },
            onRateLimit: (spec, retryAfterMs, role) =>
                policy.defer({ model: "m", endpoint: spec.baseUrl }, retryAfterMs, role)
        }), error => error.code === "aborted");

        assert.deepStrictEqual(acquired, [
            ["host:primary.example", 1],
            ["host:fallback.example", 2]
        ]);
        assert.deepStrictEqual(deferred, [["host:primary.example", 5000]]);
    });

    await test("the request executor applies host-specific RPM and emits a rate-queue event", async () => {

        const clock = fakeClock();
        const injected = createRateLimiter(clock);

        const { createAgentRequestExecutor } = require(path.join(REPO, "agent", "providers", "AgentRequestExecutor"));

        const sent = [];
        const events = [];
        const transport = {
            async request({ url, body }) {
                sent.push({ url, body: JSON.parse(body) });
                return { status: 200, header: () => null, text: async () => OK_BODY, body: null };
            }
        };

        const executor = createAgentRequestExecutor({
            transport,
            settings: { get: key => (key === "PROVIDER_RPM_OVERRIDES" ? `{"provider.example":1}` : 0) },
            logs: { record() {}, error() {} },
            endpointFor: role => ({ endpoint: role === "L1" ? "https://provider.example:8443/v1/responses" : "https://provider.example:8443/v1/chat", model: "m", api_key: "k" }),
            buildAgentRequest: () => ({ messages: [] }),
            assertRunActive() {},
            events: { emit: (name, payload) => events.push({ name, payload }) },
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
            role: "L1"
        });

        assert.equal(sent.length, 2);
        assert.equal(clock.state.sleeps.length, 1, "the second request waited one minute-slot at rpm=1");
        const queued = events.find(event => event.name === "request:rate_wait");
        assert.ok(queued, "the UI receives a rate-queue event");
        assert.equal(queued.payload.model, "m");
        assert.equal(queued.payload.role, "L1");
        assert.ok(queued.payload.wait_ms >= 60000);
        assert.ok(events.some(event => event.name === "request:rate_clear"), "the queued indicator clears when a slot is acquired");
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
    await test("request cancellation stops a queued request before transport", async () => {

        const controller = new AbortController();
        let signalCount = 0;
        let sent = 0;
        const limiter = createRateLimiter({
            now: () => 1000,
            sleep: () => {
                controller.abort();
                return Promise.resolve();
            }
        });
        const { createAgentRequestExecutor } = require(path.join(REPO, "agent", "providers", "AgentRequestExecutor"));
        const executor = createAgentRequestExecutor({
            transport: {
                async request() {
                    sent++;
                    return { status: 200, header: () => null, text: async () => OK_BODY, body: null };
                }
            },
            settings: { get: key => key === "PROVIDER_RPM" ? 1 : 0 },
            logs: { record() {}, error() {} },
            endpointFor: () => ({ endpoint: "https://provider.example/v1/chat", model: "m", api_key: "k" }),
            buildAgentRequest: () => ({ messages: [] }),
            assertRunActive() {},
            events: { emit() {} },
            createRequestSignal: () => ({
                signal: ++signalCount === 1 ? undefined : controller.signal,
                release() {}
            }),
            isRunCancelled: () => true,
            isRetryableStatus: () => true,
            logLine() {},
            limiter
        });
        const options = {
            agentDefinition: { name: "a" },
            messages: [],
            tools: [],
            responseFormat: null,
            timeoutMs: 1000,
            role: "MAIN"
        };

        await executor.sendAgentRequest(options);
        await assert.rejects(executor.sendAgentRequest(options), /Model request aborted/);
        assert.equal(sent, 1, "the cancelled queued request never reached transport");
    });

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

        /* the recorded block is visible to a fresh acquire: it must wait 30 s */
        await injected.acquire("https://provider.example/v1/chat", 100);
        assert.ok(
            clock.state.at - 1000 >= 30000 && clock.state.at - 1000 <= 30001,
            "the Retry-After deferred the endpoint by 30 s"
        );
    });

    await test("host Retry-After uses the shared hostname bucket for the request role", async () => {

        const deferred = [];
        const policy = createRateLimitPolicy({
            settings: {
                get(key) {
                    if (key === "ENDPOINT_L1_RPM") return 0;
                    if (key === "ENDPOINT_MAIN_RPM") return 100;
                    if (key === "PROVIDER_RPM_OVERRIDES") return JSON.stringify({ "provider.example": 2 });
                    if (key === "PROVIDER_RPM") return 0;
                    return 0;
                }
            },
            events: { emit() {} },
            logLine() {}
        }, {
            acquire() {},
            defer(...args) { deferred.push(args); }
        });

        policy.defer({ endpoint: "https://provider.example:8443/v1/responses" }, 5000, "L1");
        assert.deepStrictEqual(deferred[0], ["host:provider.example", 5000]);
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
