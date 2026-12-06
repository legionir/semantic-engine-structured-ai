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

        /* the recorded block is visible to a fresh acquire: it must wait 30 s */
        await injected.acquire("https://provider.example/v1/chat", 100);
        assert.ok(
            clock.state.at - 1000 >= 30000 && clock.state.at - 1000 <= 30001,
            "the Retry-After deferred the endpoint by 30 s"
        );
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
