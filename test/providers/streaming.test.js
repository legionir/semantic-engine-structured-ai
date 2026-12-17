"use strict";

/*
| Plan P5: streamed answers and their two clocks.
|   - a model that sends a token at a steady pace for longer than every
|     timeout still finishes (there is no total cap by default);
|   - a model that stops in the middle fails on the idle timeout, and the
|     message says how far it got;
|   - a model that never starts fails on the first-token timeout;
|   - the text reaches the console as throttled model:delta events that are
|     never stored (the "transient" channel);
|   - a server that ignores stream:true still works;
|   - the routed providers (AGENT_PROVIDER) use the same clocks;
|   - the standalone discussion caller goes through the shared transport
|     and the same clocks.
| The real defaults are minutes; the clocks are shortened here.
*/

const assert = require("assert");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");

process.env.WORKSPACE_ROOT = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "p5-stream-")));
process.env.STRUCTURED_AI_DATA_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "p5-stream-home-"));
process.env.PROCESS_SANDBOX_MODE = "test";
process.env.AGENT_APPROVAL = "auto";
process.env.AGENT_VERBOSE = "0";
process.env.AGENT_PRINT_FINAL = "0";
process.env.MAX_RUN_MS = "60000";

const REPO = path.resolve(__dirname, "..", "..");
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

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/* an OpenAI-compatible SSE answer: `pieces` sent `gapMs` apart, after `firstMs` */
function sse(res, { pieces, gapMs, firstMs = 0, stallAfter = Infinity, onChunk = () => {} }) {
    return (async () => {
        await sleep(firstMs);
        res.writeHead(200, { "content-type": "text/event-stream" });
        for (let index = 0; index < pieces.length; index++) {
            if (res.destroyed) return;
            if (index === stallAfter) return; /* keeps the connection open, silent */
            onChunk();
            res.write(`data: ${JSON.stringify({ id: "s1", model: "stub-model", choices: [{ index: 0, delta: { content: pieces[index] } }] })}\n\n`);
            await sleep(gapMs);
        }
        res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: pieces.length, total_tokens: 10 + pieces.length } })}\n\n`);
        res.end("data: [DONE]\n\n");
    })();
}


async function main() {

    const runtime = require(path.join(REPO, "agent", "agent.js"));
    const { createLlmCaller } = require(path.join(REPO, "agent", "discussion"));
    const { readChatCompletion, StreamWatchdog, adaptiveIdleTimeout, streamSession } = require(path.join(REPO, "agent", "providers", "ChatStream"));
    const UsageRepository = require(path.join(REPO, "agent", "persistence", "UsageRepository"));

    let handler = null;
    const bodies = [];
    const sockets = new Set();

    const server = http.createServer((req, res) => {
        let body = "";
        req.on("data", chunk => { body += chunk; });
        req.on("end", () => {
            bodies.push({ url: req.url, body: JSON.parse(body || "{}") });
            handler(req, res, bodies.at(-1).body);
        });
    });
    server.on("connection", socket => {
        sockets.add(socket);
        socket.on("close", () => sockets.delete(socket));
    });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${server.address().port}/v1`;

    const s = runtime.settings;
    s.set("AGENT_BASE_URL", base);
    s.set("ENDPOINT_MAIN_MODEL", "stub-model");
    s.set("AGENT_PROFILE", "lite");
    s.set("MAX_REQUEST_RETRIES", 0);
    s.set("MODEL_FIRST_TOKEN_TIMEOUT_MS", 1200);
    s.set("MODEL_IDLE_TIMEOUT_MS", 1000);

    async function withSettings(values, run) {
        const previous = Object.keys(values).map(key => [key, s.get(key)]);
        for (const [key, value] of Object.entries(values)) s.set(key, value);
        try { return await run(); }
        finally { for (const [key, value] of previous) s.set(key, value); }
    }

    // Record counts and transport state per response, never headers or text.
    function recordAttempts(send) {
        const attempts = [];
        handler = (req, res) => {
            const record = { path: new URL(req.url, base).pathname, chunks: 0, finished: false };
            attempts.push(record);
            res.once("finish", () => { record.finished = true; });
            return send(res, () => record.chunks++);
        };
        return attempts;
    }

    function assertEarly(attempts, label) {
        const detail = JSON.stringify(attempts);
        assert.equal(attempts.length, 1, `${label}: expected one mock response; ${detail}`);
        assert.ok(attempts[0].chunks > 0 && attempts[0].chunks < 512 && !attempts[0].finished,
            `${label}: did not abandon the response early; ${detail}`);
    }

    const live = [];
    const stored = [];
    runtime.events.bus.on("transient", event => live.push(event));
    runtime.events.bus.on("event", event => stored.push(event));

    await test("idle timeout adapts to the median and maximum observed TTFB per model", async () => {
        assert.equal(adaptiveIdleTimeout("test-provider", "adaptive-model", 1000), 1000);
        await UsageRepository.append({
            type: "request:end",
            outcome: "answered",
            provider: "test-provider",
            model: "adaptive-model",
            ttfb_ms: 2000,
            prompt_tokens: 1,
            completion_tokens: 1
        });
        await UsageRepository.append({
            type: "request:end",
            outcome: "answered",
            provider: "test-provider",
            model: "adaptive-model",
            ttfb_ms: 4000,
            prompt_tokens: 1,
            completion_tokens: 1
        });
        await UsageRepository.flush();
        assert.deepEqual(UsageRepository.ttfbStats("test-provider", "adaptive-model"), { samples: 2, median_ms: 3000, max_ms: 4000 });
        assert.equal(adaptiveIdleTimeout("test-provider", "adaptive-model", 1000), 8000);
        assert.equal(adaptiveIdleTimeout("test-provider", "adaptive-model", 12000), 12000);
    });

    await test("usage summaries expose per-model median TTFB", () => {
        const summary = UsageRepository.summarize([
            { model: "m", provider: "p", ttfb_ms: 100, prompt_tokens: 1, completion_tokens: 1 },
            { model: "m", provider: "p", ttfb_ms: 300, prompt_tokens: 1, completion_tokens: 1 },
            { model: "m", provider: "p", ttfb_ms: 900, prompt_tokens: 1, completion_tokens: 1 }
        ]);
        assert.equal(summary.totals.ttfb_median_ms, 300);
        assert.equal(summary.by_model[0].ttfb_median_ms, 300);
        assert.equal(summary.by_provider_model[0].ttfb_median_ms, 300);
    });

    await test("reasoning_content chunks keep the idle watchdog alive", async () => {
        bodies.length = 0;
        handler = async (req, res) => {
            res.writeHead(200, { "content-type": "text/event-stream" });
            const send = payload => res.write(`data: ${JSON.stringify(payload)}\n\n`);
            send({ choices: [{ index: 0, delta: { reasoning_content: "thinking one" } }] });
            await sleep(700);
            send({ choices: [{ index: 0, delta: { reasoning_content: "thinking two" } }] });
            await sleep(700);
            send({ choices: [{ index: 0, delta: { reasoning_content: "thinking three" } }] });
            await sleep(700);
            send({ choices: [{ index: 0, delta: { content: JSON.stringify({
                version: "1.0",
                action: "final",
                tool_calls: null,
                delegations: null,
                response: { type: "text", content: "done" },
                data: null,
                error: null,
                performed: null
            }) }, finish_reason: "stop" }] });
            res.end("data: [DONE]\n\n");
        };
        s.set("MODEL_IDLE_TIMEOUT_MS", 1000);
        const action = await runtime.runAgent({ task: "wait through reasoning heartbeats" });
        assert.equal(action.response.content, "done");
    });

    await test("defaults: streaming on, first token 5 min, idle 120 s, no total cap", async () => {
        for (const key of ["MODEL_STREAM", "MODEL_FIRST_TOKEN_TIMEOUT_MS", "MODEL_IDLE_TIMEOUT_MS", "MAX_REQUEST_MS"]) {
            const definition = s.definitionOf(key);
            assert.ok(definition, key);
        }
        assert.equal(s.definitionOf("MODEL_STREAM").default, true);
        assert.equal(s.definitionOf("MODEL_FIRST_TOKEN_TIMEOUT_MS").default, 300000);
        assert.equal(s.definitionOf("MODEL_IDLE_TIMEOUT_MS").default, 120000);
        assert.equal(s.definitionOf("MAX_REQUEST_MS").default, 0);
    });

    await test("a steady stream longer than every timeout finishes; text arrives as throttled model:delta", async () => {
        bodies.length = 0;
        live.length = 0;
        stored.length = 0;
        const pieces = Array.from({ length: 40 }, (_, index) => `word${index} `);
        handler = (req, res) => sse(res, { pieces, gapMs: 60, firstMs: 900 });
        const started = Date.now();
        const action = await runtime.runAgent({ task: "write slowly" });
        const took = Date.now() - started;
        assert.equal(action.error, null, JSON.stringify(action.error));
        assert.ok(JSON.stringify(action.response).includes(pieces.join("").trim()), JSON.stringify(action.response));
        assert.ok(took > 2500, `ran ${took} ms, longer than both clocks`);
        assert.equal(bodies[0].body.stream, true);
        assert.deepEqual(bodies[0].body.stream_options, { include_usage: true });
        const deltas = live.filter(event => event.type === "model:delta");
        assert.ok(deltas.length >= 2, `${deltas.length} deltas`);
        assert.ok(deltas.length < pieces.length, "throttled: fewer events than chunks");
        assert.equal(deltas.map(event => event.text).join(""), pieces.join(""));
        assert.ok(!stored.some(event => event.type === "model:delta"), "never on the stored channel");
    });

    await test("a stream that stops in the middle fails on the idle timeout and says how far it got", async () => {
        handler = (req, res) => sse(res, { pieces: ["one ", "two ", "three "], gapMs: 100, stallAfter: 2 });
        const started = Date.now();
        await assert.rejects(() => runtime.runAgent({ task: "stall" }), /MODEL_IDLE_TIMEOUT_MS\), after 8 characters/);
        assert.ok(Date.now() - started < 6000);
    });

    await test("a model stuck repeating itself is stopped early, on both paths; real answers are not", async () => {
        const { describeLoop } = require(path.join(REPO, "agent", "providers", "RepetitionGuard"));
        /* the loop seen in the console: the closing of an action, over and over */
        const unit = ",\"version\\\":\\\"1.0\\\"}],\"\n\n    ";
        const pieces = [`{"version":"1.0","action":"tool_call","tool_calls":[{"id":"c1","name":"terminal_exec","arguments":{"command":"cd packages\\\\database`, ...Array(3000).fill(unit)];
        for (const provider of ["openai-compatible", "openai"]) {
            await withSettings({ AGENT_PROVIDER: provider, AGENT_API_KEY: "sk-test", MAX_MALFORMED_RESPONSES: 0 }, async () => {
                const attempts = recordAttempts((res, onChunk) => sse(res, { pieces, gapMs: 2, onChunk }));
                const failure = await runtime.runAgent({ task: `loop ${provider}` }).then(() => null, error => error);
                assert.match(String(failure?.message), /stuck repeating the same text .*times\) \(MODEL_REPETITION_GUARD\), after \d+ characters; the partial answer was discarded/, `${provider}: ${JSON.stringify(attempts)}`);
                assert.equal(failure.repetition, true, "the error says it was a loop, so the retry can say so");
                assertEarly(attempts, provider);
            });
        }
        /* a loop with small variations between copies (the tab-separated lines) */
        const varied = Array.from({ length: 60 }, (_, i) => (i % 5 === 0 ? ',"version"\t,"version"\t,"version"' : ',"version\\":\\"1.0\\"}],"')).join("\n\n    ") + "\n";
        assert.match(describeLoop(varied), /stuck repeating/);
        /* real text: sources, JSON with similar rows, a long rule line */
        for (const file of ["README.md", "package-lock.json", "agent/providers/ChatStream.js"]) {
            assert.equal(describeLoop(fs.readFileSync(path.join(REPO, file), "utf8").slice(0, 4000)), null, file);
        }
        /* the retry after a loop carries one short note; any other retry replays as is */
        const { withRepetitionNote } = require(path.join(REPO, "agent", "runtime", "RetryController"));
        const asked = { messages: [{ role: "user", content: "task" }], scope: "main_agent" };
        assert.equal(withRepetitionNote(asked, null), asked);
        assert.equal(withRepetitionNote(asked, Object.assign(new Error("http 500"), { retryable: true })), asked);
        const noted = withRepetitionNote(asked, Object.assign(new Error("loop"), { repetition: true }));
        assert.equal(noted.messages.length, 2);
        assert.equal(asked.messages.length, 1, "the run's own history is not touched");
        assert.match(noted.messages[1].content, /kept repeating the same text/);
        assert.equal(withRepetitionNote(noted, { repetition: true }).messages.length, 2, "a second loop does not stack notes");
        const { promptPath } = require(path.join(REPO, "agent", "prompt", "RuntimeContextBuilder"));
        assert.equal(promptPath("C:\\work\\app", "win32"), "C:/work/app", "Windows roots are shown with /");
        assert.equal(promptPath("/srv/app", "linux"), "/srv/app");
        assert.equal(describeLoop(`# Title\n${"=".repeat(80)}\n${Array.from({ length: 50 }, (_, i) => `| row ${i} | ok |`).join("\n")}\n`), null);
    });

    await test("a loop in the reasoning or in a native tool call's arguments is stopped early too", async () => {
        /* chunks shaped as the provider sends them: reasoning_content, or tool_calls[].function.arguments */
        const stream = (res, delta, onChunk) => (async () => {
            res.writeHead(200, { "content-type": "text/event-stream" });
            for (let index = 0; index < 3000 && !res.destroyed; index++) {
                onChunk();
                res.write(`data: ${JSON.stringify({ id: "s1", model: "stub-model", choices: [{ index: 0, delta: delta(index) }] })}\n\n`);
                await sleep(2);
            }
            res.end("data: [DONE]\n\n");
        })();
        const cases = [
            ["in its reasoning", () => ({ reasoning_content: "I will check the file again and then " })],
            ["in a tool call", index => ({ tool_calls: [{ index: 0, ...(index === 0 ? { id: "c1", type: "function", function: { name: "fs_read", arguments: "{\"path\":\"" } } : { function: { arguments: "a/b/c\\\\d/" } }) }] })]
        ];
        for (const provider of ["openai-compatible", "openai"]) {
            await withSettings({ AGENT_PROVIDER: provider, AGENT_API_KEY: "sk-test", MAX_MALFORMED_RESPONSES: 0 }, async () => {
                for (const [where, delta] of cases) {
                    const label = `${provider} ${where}`;
                    const attempts = recordAttempts((res, onChunk) => stream(res, delta, onChunk));
                    const failure = await runtime.runAgent({ task: `loop ${label}` }).then(() => null, error => error);
                    assert.ok(String(failure?.message).includes(`${where} (MODEL_REPETITION_GUARD)`),
                        `${label}: expected repetition rejection; ${JSON.stringify(attempts)}`);
                    assert.equal(failure.repetition, true);
                    assertEarly(attempts, label);
                }
            });
        }
    });

    await test("routed argument fragments trip the guard without publishing argument content", async () => {
        const deltas = [];
        const controller = new AbortController();
        const live = streamSession({ settings: s, events: { emit: (name, value) => deltas.push([name, value]) } }, {}, { signal: controller.signal });
        try {
            assert.throws(() => {
                for (let i = 0; i < 160; i++) live.providerDelta({ type: "tool_call", arguments: "fixture word " });
            }, /MODEL_REPETITION_GUARD/);
            assert.equal(live.signal.aborted, true);
            assert.match(live.abortReason(), /in a tool call \(MODEL_REPETITION_GUARD\)/);
            assert.ok(!live.abortReason().includes("fixture word"));
            live.deltas.flush();
            assert.deepEqual(deltas, []);
        } finally {
            live.watchdog.stop();
        }
    });

    await test("a model that never starts fails on the first-token timeout", async () => {
        handler = () => {};
        await assert.rejects(() => runtime.runAgent({ task: "silent" }), /sent nothing for 1200 ms \(MODEL_FIRST_TOKEN_TIMEOUT_MS\)/);
    });

    await test("a server that ignores stream:true and answers with JSON still works", async () => {
        handler = (req, res) => {
            res.setHeader("content-type", "application/json");
            res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: "plain json" }, finish_reason: "stop" }] }));
        };
        const action = await runtime.runAgent({ task: "json" });
        assert.equal(action.error, null);
        assert.match(JSON.stringify(action.response), /plain json/);
    });

    await test("MODEL_STREAM=false sends no stream flag", async () => {
        s.set("MODEL_STREAM", false);
        bodies.length = 0;
        await runtime.runAgent({ task: "json" });
        assert.equal(bodies[0].body.stream, undefined);
        s.reset("MODEL_STREAM");
    });

    await test("routed providers (AGENT_PROVIDER) stream with the same clocks", async () => {
        await withSettings({ AGENT_PROVIDER: "openai", AGENT_API_KEY: "sk-test" }, async () => {
            live.length = 0;
            bodies.length = 0;
            const pieces = Array.from({ length: 10 }, (_, index) => `r${index} `);
            handler = (req, res) => sse(res, { pieces, gapMs: 200, firstMs: 900 });
            const action = await runtime.runAgent({ task: "routed" });
            assert.equal(action.error, null, JSON.stringify(action.error));
            assert.equal(bodies[0].body.stream, true);
            assert.equal(live.filter(event => event.type === "model:delta").map(event => event.text).join(""), pieces.join(""));

            await withSettings({ ENDPOINT_MAIN_MODEL: "stub-routed-idle-isolated" }, async () => {
                const attempts = recordAttempts((res, onChunk) => sse(res, { pieces: ["a ", "b "], gapMs: 50, stallAfter: 1, onChunk }));
                await assert.rejects(() => runtime.runAgent({ task: "routed stall" }), /MODEL_IDLE_TIMEOUT_MS/);
                assertEarly(attempts, "routed idle stall");
            });
        });
    });

    await test("routed streams carry reasoning to the console and into agent:thinking", async () => {
        s.set("AGENT_PROVIDER", "openai");
        s.set("AGENT_API_KEY", "sk-test");
        live.length = 0;
        stored.length = 0;
        const thinks = ["check", "ing the ", "plan. "];
        const says = ["done."];
        /* reasoning_content deltas first, then the answer — shaped as an
           OpenAI-compatible server sends them */
        handler = (req, res) => (async () => {
            await sleep(30);
            res.writeHead(200, { "content-type": "text/event-stream" });
            for (const piece of thinks) {
                res.write(`data: ${JSON.stringify({ id: "s1", model: "stub-model", choices: [{ index: 0, delta: { reasoning_content: piece } }] })}\n\n`);
                await sleep(30);
            }
            for (const piece of says) {
                res.write(`data: ${JSON.stringify({ id: "s1", model: "stub-model", choices: [{ index: 0, delta: { content: piece } }] })}\n\n`);
                await sleep(30);
            }
            res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 5, completion_tokens: 6, total_tokens: 11 } })}\n\n`);
            res.end("data: [DONE]\n\n");
        })();
        const action = await runtime.runAgent({ task: "routed reasoning" });
        assert.equal(action.error, null, JSON.stringify(action.error));
        const deltas = live.filter(event => event.type === "model:delta");
        assert.equal(deltas.map(event => event.reasoning || "").join(""), thinks.join(""), "reasoning rides model:delta to the console");
        assert.equal(deltas.map(event => event.text || "").join(""), says.join(""), "the answer text rides alongside");
        const thinking = stored.find(event => event.type === "agent:thinking");
        assert.ok(thinking, "the finished reasoning is reported as agent:thinking");
        assert.match(thinking.content, /checking the plan/);
        assert.ok(!stored.some(event => event.type === "model:delta"), "model:delta never reaches the stored channel");
        s.reset("AGENT_PROVIDER");
    });

    await test("the standalone discussion caller streams through the transport and its clocks", async () => {
        bodies.length = 0;
        const caller = createLlmCaller({ endpointFor: () => ({ endpoint: `${base}/chat/completions`, model: "stub-model" }) });
        handler = (req, res) => sse(res, { pieces: ["I ", "agree."], gapMs: 300, firstMs: 900 });
        s.set("MODEL_STREAM", true);
        const answer = await caller([{ role: "user", content: "hi" }], { id: "critic" });
        assert.equal(answer.content, "I agree.");

        handler = (req, res) => sse(res, { pieces: ["x ", "y "], gapMs: 50, stallAfter: 1 });
        await assert.rejects(() => caller([{ role: "user", content: "hi" }], { id: "critic" }), /MODEL_IDLE_TIMEOUT_MS/);
    });

    await test("tool calls and reasoning are assembled from a stream", async () => {
        const chunks = [
            { choices: [{ delta: { reasoning_content: "think " } }] },
            { choices: [{ delta: { tool_calls: [{ index: 0, id: "c1", type: "function", function: { name: "fs_read", arguments: "{\"pa" } }] } }] },
            { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: "th\":\"a\"}" } }] } }] },
            { choices: [{ delta: {}, finish_reason: "tool_calls" }] }
        ];
        const text = chunks.map(chunk => `data: ${JSON.stringify(chunk)}\n\n`).join("") + "data: [DONE]\n\n";
        const response = {
            header: () => "text/event-stream",
            body: (async function* () { yield Buffer.from(text); })()
        };
        const watchdog = new StreamWatchdog({ firstTokenMs: 1000, idleMs: 1000 });
        const { data } = await readChatCompletion(response, { watchdog });
        watchdog.stop();
        const message = data.choices[0].message;
        assert.equal(data.choices[0].finish_reason, "tool_calls");
        assert.equal(message.reasoning_content, "think ");
        assert.equal(message.content, null);
        assert.deepEqual(message.tool_calls, [{ id: "c1", type: "function", function: { name: "fs_read", arguments: "{\"path\":\"a\"}" } }]);
    });

    for (const socket of sockets) socket.destroy();
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(resolve));

    const passed = results.filter(Boolean).length;
    console.log(`\n${passed}/${results.length} passed`);
    process.exit(passed === results.length ? 0 : 1);
}

main().catch(error => {
    console.error(error);
    process.exit(1);
});
