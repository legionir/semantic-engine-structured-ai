"use strict";

/*
| Provider refusals that are not about the task: the runtime's own fields on
| history messages (422 extra_forbidden on turn_id) and optional parameters a
| model does not take (temperature disabled, max_tokens renamed, ...). The
| request goes again without them, and the model is remembered.
*/

const assert = require("assert");
const path = require("path");

const ROOT = path.join(__dirname, "..", "..");
const { OpenAICompatibleProvider, OpenAIChatProvider } = require(path.join(ROOT, "agent", "providers", "OpenAIChatProvider"));
const { AnthropicProvider } = require(path.join(ROOT, "agent", "providers", "AnthropicProvider"));
const { ProviderError } = require(path.join(ROOT, "agent", "providers", "ProviderError"));
const compatibility = require(path.join(ROOT, "agent", "providers", "RequestCompatibility"));

let passed = 0;
let total = 0;

async function test(name, fn) {
    total++;
    try {
        compatibility.forgetLearned();
        await fn();
        passed++;
        console.log(`  ok   ${name}`);
    } catch (error) {
        console.log(`  FAIL ${name}\n       ${error && error.stack ? error.stack.split("\n").slice(0, 4).join("\n       ") : error}`);
    }
}


const OK_BODY = {
    id: "x",
    choices: [{ index: 0, message: { role: "assistant", content: "fine" }, finish_reason: "stop" }],
    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 }
};


/* answers each request with the next reply; replies may be functions of the body */
function fakeTransport(replies) {

    const sent = [];

    return {
        sent,
        async request({ url, body }) {
            const parsed = JSON.parse(body);
            sent.push({ url, body: parsed });
            const next = replies.length > 1 ? replies.shift() : replies[0];
            const reply = typeof next === "function" ? next(parsed) : next;
            const status = reply.status || 200;
            const text = JSON.stringify(reply.body === undefined ? OK_BODY : reply.body);
            return { status, header: () => null, text: async () => text, body: null };
        }
    };
}


const HISTORY = [
    { role: "system", content: "rules" },
    { role: "user", turn_id: "turn-1795897027661-2", at: 1, kind: "message", content: "first" },
    { role: "assistant", content: "answer", reasoning_content: "thoughts", refusal: null, tool_calls: null },
    { role: "user", turn_id: "turn-1795897561359-3", content: "second" }
];


async function main() {

    console.log("provider request compatibility");

    await test("history messages go out with the chat format's fields only (no turn_id, at, kind, reasoning)", async () => {
        const transport = fakeTransport([{}]);
        const provider = new OpenAICompatibleProvider({ provider: "openai-compatible", baseUrl: "http://llm.local/v1", model: "m" }, { transport });
        await provider.complete({ messages: HISTORY });
        assert.deepEqual(transport.sent[0].body.messages, [
            { role: "system", content: "rules" },
            { role: "user", content: "first" },
            { role: "assistant", content: "answer" },
            { role: "user", content: "second" }
        ]);
        assert.equal(HISTORY[1].turn_id, "turn-1795897027661-2", "the runtime's own history keeps its fields");
    });

    await test("tool calls and tool results keep their ids", async () => {
        const transport = fakeTransport([{}]);
        const provider = new OpenAIChatProvider({ provider: "openai", apiKey: "k", model: "m" }, { transport });
        const call = { id: "c1", type: "function", function: { name: "read", arguments: "{}" } };
        await provider.complete({ messages: [
            { role: "user", content: "go", name: "operator" },
            { role: "assistant", content: null, tool_calls: [call] },
            { role: "tool", tool_call_id: "c1", content: "ok", turn_id: "t" }
        ] });
        assert.deepEqual(transport.sent[0].body.messages, [
            { role: "user", content: "go", name: "operator" },
            { role: "assistant", content: null, tool_calls: [call] },
            { role: "tool", content: "ok", tool_call_id: "c1" }
        ]);
    });

    await test("\"temperature is disabled for this model\": sent again without it, and not sent next time", async () => {
        const transport = fakeTransport([
            body => body.temperature !== undefined
                ? { status: 400, body: { error: { message: "temperature is disabled for this model.", type: "invalid_request_error", code: "invalid_model_parameters" } } }
                : {}
        ]);
        const provider = new OpenAICompatibleProvider({ provider: "openai-compatible", baseUrl: "http://llm.local/v1", model: "reasoner", temperature: 0.2 }, { transport });
        const answer = await provider.complete({ messages: HISTORY });
        assert.equal(answer.choices[0].message.content, "fine");
        assert.deepEqual(transport.sent.map(item => item.body.temperature), [0.2, undefined]);

        /* a new provider object (the router builds one per request) already knows */
        const again = new OpenAICompatibleProvider({ provider: "openai-compatible", baseUrl: "http://llm.local/v1", model: "reasoner", temperature: 0.2 }, { transport });
        await again.complete({ messages: HISTORY });
        assert.equal(transport.sent.length, 3);
        assert.equal(transport.sent[2].body.temperature, undefined);
        assert.deepEqual(compatibility.describeLearned()[0].dropped, ["temperature"]);

        /* another model on the same endpoint still gets its temperature */
        const other = new OpenAICompatibleProvider({ provider: "openai-compatible", baseUrl: "http://llm.local/v1", model: "chat", temperature: 0.2 }, { transport: fakeTransport([{}]) });
        const otherTransport = other.transport;
        await other.complete({ messages: HISTORY });
        assert.equal(otherTransport.sent[0].body.temperature, 0.2);
    });

    await test("OpenAI's unsupported_value / unsupported_parameter refusals for temperature", async () => {
        for (const error of [
            { message: "Unsupported value: 'temperature' does not support 0.2 with this model. Only the default (1) value is supported.", type: "invalid_request_error", param: "temperature", code: "unsupported_value" },
            { message: "Unsupported parameter: 'temperature' is not supported with this model.", type: "invalid_request_error", param: "temperature", code: "unsupported_parameter" }
        ]) {
            compatibility.forgetLearned();
            const transport = fakeTransport([body => body.temperature !== undefined ? { status: 400, body: { error } } : {}]);
            const provider = new OpenAIChatProvider({ provider: "openai", apiKey: "k", model: "o3", temperature: 0.2 }, { transport });
            await provider.complete({ messages: HISTORY });
            assert.deepEqual(transport.sent.map(item => "temperature" in item.body), [true, false]);
        }
    });

    await test("max_tokens refused in favour of max_completion_tokens is renamed", async () => {
        const transport = fakeTransport([
            body => body.max_tokens !== undefined
                ? { status: 400, body: { error: { message: "Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead.", type: "invalid_request_error", param: "max_tokens", code: "unsupported_parameter" } } }
                : {}
        ]);
        const provider = new OpenAIChatProvider({ provider: "openai", apiKey: "k", model: "gpt-5" }, { transport });
        await provider.complete({ messages: HISTORY, maxTokens: 800 });
        assert.deepEqual(transport.sent.map(item => [item.body.max_tokens, item.body.max_completion_tokens]), [[800, undefined], [undefined, 800]]);
    });

    await test("a pydantic 422 names the field: a body parameter is dropped, a message field is left out", async () => {
        const transport = fakeTransport([
            body => body.parallel_tool_calls !== undefined
                ? { status: 422, body: { detail: [{ type: "extra_forbidden", loc: ["body", "parallel_tool_calls"], msg: "Extra inputs are not permitted", input: true }] } }
                : body.messages.some(message => "name" in message)
                    ? { status: 422, body: { detail: [{ type: "extra_forbidden", loc: ["body", "messages", 0, "user", "name"], msg: "Extra inputs are not permitted" }] } }
                    : {}
        ]);
        const provider = new OpenAICompatibleProvider({ provider: "openai-compatible", baseUrl: "http://strict.local/v1", model: "m" }, { transport });
        const tools = [{ type: "function", function: { name: "read", parameters: { type: "object" } } }];
        await provider.complete({ messages: [{ role: "user", name: "op", content: "hi" }], tools, parallelToolCalls: true });
        assert.equal(transport.sent.length, 3);
        assert.deepEqual(transport.sent[2].body.messages, [{ role: "user", content: "hi" }]);
        assert.equal(transport.sent[2].body.parallel_tool_calls, undefined);
        assert.ok(Array.isArray(transport.sent[2].body.tools), "the tools themselves stay");
    });

    await test("the 422 detail is readable in the error message", () => {
        const error = ProviderError.fromHttp("openai-compatible", 422, () => null, JSON.stringify({
            detail: [{ type: "extra_forbidden", loc: ["body", "messages", 8, "user", "turn_id"], msg: "Extra inputs are not permitted", input: "turn-1" }]
        }));
        assert.match(error.message, /HTTP 422 \(extra_forbidden\): body\.messages\.8\.user\.turn_id: Extra inputs are not permitted/);
    });

    await test("a refusal that is not about an optional parameter is not repeated", async () => {
        for (const reply of [
            { status: 400, body: { error: { message: "This model's maximum context length is 8192 tokens.", type: "invalid_request_error", code: "context_length_exceeded" } } },
            { status: 401, body: { error: { message: "temperature is disabled for this key", type: "auth" } } },
            { status: 404, body: { error: { message: "The model `nope` does not exist", type: "invalid_request_error" } } }
        ]) {
            compatibility.forgetLearned();
            const transport = fakeTransport([reply]);
            const provider = new OpenAICompatibleProvider({ provider: "openai-compatible", baseUrl: "http://llm.local/v1", model: "m", temperature: 0.2 }, { transport });
            await assert.rejects(provider.complete({ messages: HISTORY }), error => error instanceof ProviderError);
            assert.equal(transport.sent.length, 1, reply.body.error.message);
        }
    });

    await test("a parameter that was not sent is never blamed, and a refusal that persists ends after one repeat", async () => {
        const transport = fakeTransport([{ status: 400, body: { error: { message: "temperature is disabled for this model." } } }]);
        const provider = new OpenAICompatibleProvider({ provider: "openai-compatible", baseUrl: "http://llm.local/v1", model: "m", temperature: 0.2 }, { transport });
        await assert.rejects(provider.complete({ messages: HISTORY }), /temperature is disabled/);
        assert.equal(transport.sent.length, 2, "dropped once; the same refusal without it is a real error");
    });

    await test("Anthropic: a temperature the model refuses is dropped the same way", async () => {
        const transport = fakeTransport([
            body => body.temperature !== undefined
                ? { status: 400, body: { type: "error", error: { type: "invalid_request_error", message: "`temperature` is deprecated for this model." } } }
                : { body: { id: "m", type: "message", role: "assistant", content: [{ type: "text", text: "fine" }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } } }
        ]);
        const provider = new AnthropicProvider({ provider: "anthropic", apiKey: "k", model: "claude-x", temperature: 0.3 }, { transport });
        const answer = await provider.complete({ messages: HISTORY, maxTokens: 100 });
        assert.equal(answer.choices[0].message.content, "fine");
        assert.deepEqual(transport.sent.map(item => item.body.temperature), [0.3, undefined]);
    });

    /* the default path: one OpenAI-compatible endpoint, the request sent as built */
    function directExecutor(transport, built) {
        const { createAgentRequestExecutor } = require(path.join(ROOT, "agent", "providers", "AgentRequestExecutor"));
        const settings = { get: key => (key === "RESPONSE_FORMAT_MODE" ? "auto" : ""), definitionOf: () => null };
        return createAgentRequestExecutor({
            transport,
            settings,
            logs: { record() {}, error() {} },
            endpointFor: () => ({ endpoint: "http://gateway.test/v1/chat/completions", model: "o-model", api_key: "k" }),
            buildAgentRequest: () => JSON.parse(JSON.stringify(built)),
            assertRunActive() {},
            events: { emit() {} },
            createRequestSignal: () => ({ signal: undefined, release() {}, reason: null }),
            isRetryableStatus: status => status >= 500,
            isRunCancelled: () => false,
            logLine() {},
            recordUsage() {}
        });
    }

    await test("the direct OpenAI-compatible path strips turn_id and drops a refused temperature, once per model", async () => {
        const transport = fakeTransport([
            { status: 400, body: { error: { message: "temperature is disabled for this model", type: "invalid_request_error", code: "invalid_model_parameters" } } },
            {}
        ]);
        const built = { model: "o-model", messages: HISTORY, temperature: 0.2, max_tokens: 500, tools: [], parallel_tool_calls: true };
        const executor = directExecutor(transport, built);

        const first = await executor.sendAgentRequest({ messages: HISTORY, responseFormat: null, timeoutMs: 1000 });
        assert.equal(first.choices[0].message.content, "fine");
        assert.equal(transport.sent.length, 2);
        assert.equal(transport.sent[0].body.temperature, 0.2);
        assert.ok(!("temperature" in transport.sent[1].body), "sent again without temperature");
        assert.equal(transport.sent[1].body.max_tokens, 500, "the rest of the request is unchanged");
        for (const item of transport.sent) {
            assert.ok(item.body.messages.every(message => !("turn_id" in message)), "turn_id never leaves the runtime");
        }

        await executor.sendAgentRequest({ messages: HISTORY, responseFormat: null, timeoutMs: 1000 });
        assert.equal(transport.sent.length, 3, "the model is remembered: no failed first try");
        assert.ok(!("temperature" in transport.sent[2].body));
    });

    await test("the direct path renames max_tokens and reports a refusal it cannot fix", async () => {
        const transport = fakeTransport([
            { status: 400, body: { error: { message: "Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead.", param: "max_tokens", code: "unsupported_parameter" } } },
            {},
            { status: 400, body: { error: { message: "This model's maximum context length is 8192 tokens", code: "context_length_exceeded" } } }
        ]);
        const built = { model: "o-model", messages: HISTORY, max_tokens: 500 };
        const executor = directExecutor(transport, built);

        await executor.sendAgentRequest({ messages: HISTORY, responseFormat: null, timeoutMs: 1000 });
        assert.equal(transport.sent[1].body.max_completion_tokens, 500);
        assert.ok(!("max_tokens" in transport.sent[1].body));

        await assert.rejects(
            executor.sendAgentRequest({ messages: HISTORY, responseFormat: null, timeoutMs: 1000 }),
            error => error.status === 400
        );
        assert.equal(transport.sent.length, 3, "a context-length refusal is not repeated");
    });

    await test("the direct path retries a truncated answer once with a larger output limit", async () => {
        const partial = {
            choices: [{ index: 0, message: { role: "assistant", content: "partial" }, finish_reason: "length" }],
            usage: { prompt_tokens: 10, completion_tokens: 500, total_tokens: 510 }
        };
        const complete = {
            choices: [{ index: 0, message: { role: "assistant", content: "complete" }, finish_reason: "stop" }],
            usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 }
        };
        const transport = fakeTransport([{ body: partial }, { body: complete }]);
        const executor = directExecutor(transport, {
            model: "o-model",
            messages: HISTORY,
            max_tokens: 500
        });

        const answer = await executor.sendAgentRequest({
            messages: HISTORY,
            responseFormat: null,
            timeoutMs: 1000
        });

        assert.equal(answer.choices[0].message.content, "complete");
        assert.deepEqual(transport.sent.map(item => item.body.max_tokens), [500, 1524]);
    });

    await test("the retry preserves max_completion_tokens for compatible providers", async () => {
        const partial = {
            choices: [{ index: 0, message: { role: "assistant", content: "partial" }, finish_reason: "length" }],
            usage: { prompt_tokens: 10, completion_tokens: 500, total_tokens: 510 }
        };
        const complete = {
            choices: [{ index: 0, message: { role: "assistant", content: "complete" }, finish_reason: "stop" }],
            usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 }
        };
        const transport = fakeTransport([{ body: partial }, { body: complete }]);
        const executor = directExecutor(transport, {
            model: "o-model",
            messages: HISTORY,
            max_completion_tokens: 500
        });

        const answer = await executor.sendAgentRequest({
            messages: HISTORY,
            responseFormat: null,
            timeoutMs: 1000
        });

        assert.equal(answer.choices[0].message.content, "complete");
        assert.deepEqual(
            transport.sent.map(item => ({
                max_tokens: item.body.max_tokens,
                max_completion_tokens: item.body.max_completion_tokens
            })),
            [
                { max_tokens: undefined, max_completion_tokens: 500 },
                { max_tokens: undefined, max_completion_tokens: 1524 }
            ]
        );
    });

    await test("a second truncated answer is returned without a third request", async () => {
        const partial = {
            choices: [{ index: 0, message: { role: "assistant", content: "partial" }, finish_reason: "length" }],
            usage: { prompt_tokens: 10, completion_tokens: 500, total_tokens: 510 }
        };
        const transport = fakeTransport([{ body: partial }, { body: partial }]);
        const executor = directExecutor(transport, {
            model: "o-model",
            messages: HISTORY,
            max_tokens: 500
        });

        const answer = await executor.sendAgentRequest({
            messages: HISTORY,
            responseFormat: null,
            timeoutMs: 1000
        });

        assert.equal(answer.choices[0].finish_reason, "length");
        assert.equal(transport.sent.length, 2);
    });

    console.log(`\n${passed}/${total} passed`);
    if (passed !== total) process.exit(1);
}

main().catch(error => {
    console.error(error);
    process.exit(1);
});
