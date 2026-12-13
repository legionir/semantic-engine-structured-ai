"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { Readable, PassThrough } = require("node:stream");
const { readLines, readSse } = require("../../agent/providers/StreamReaders");
const { readNodeResponse } = require("../../agent/tools/network/BoundedResponse");
const { OpenAIChatProvider } = require("../../agent/providers/OpenAIChatProvider");
const { AnthropicProvider } = require("../../agent/providers/AnthropicProvider");
const { GeminiProvider } = require("../../agent/providers/GeminiProvider");
const { OllamaProvider } = require("../../agent/providers/OllamaProvider");
const { BedrockProvider } = require("../../agent/providers/BedrockProvider");

const body = (...chunks) => ({ body: Readable.from(chunks.map(value => Buffer.from(value))) });
const check = async source => { for await (const item of source) void item; };

test("line and message readers cap buffering", async () => {
    await assert.rejects(() => check(readLines(body("x".repeat(2 * 1024 * 1024 + 1)).body)), /line exceeded/);
    const piece = `data: ${"x".repeat(1024 * 1024)}\n`;
    await assert.rejects(() => check(readSse(body(piece, piece).body)), /event exceeded/);
});

test("provider adapters require protocol completion", async () => {
    const done = {
        OpenAIChatProvider: `data: {"choices":[{"delta":{"content":"hello"},"finish_reason":"stop"}]}\n\n`,
        AnthropicProvider: `data: {"type":"message_stop"}\n\n`,
        GeminiProvider: `data: {"candidates":[{"finishReason":"STOP"}]}\n\n`,
        OllamaProvider: `{"done":true,"message":{"content":"hello"}}\n`
    };
    for (const Adapter of [OpenAIChatProvider, AnthropicProvider, GeminiProvider, OllamaProvider, BedrockProvider]) {
        const provider = new Adapter();
        await assert.rejects(() => provider.readStream(body(), { model: "fixture" }, () => {}), /terminal response/);
        if (done[Adapter.name]) {
            const response = await provider.readStream(body(done[Adapter.name]), { model: "fixture" }, () => {});
            assert.ok(response.choices?.length > 0, Adapter.name);
        }
    }
});

test("network body reading honors abort, bounds consumption and preserves split UTF-8", async () => {
    const text = Buffer.from("éa");
    const received = await readNodeResponse(Readable.from([text.subarray(0, 1), text.subarray(1)]), 5);
    assert.deepEqual(received, { text: "éa", bytes: 3, truncated: false });
    const limited = await readNodeResponse(Readable.from([Buffer.from("same test fixture")]), 4);
    assert.equal(limited.text, "same");
    assert.equal(limited.truncated, true);
    const controller = new AbortController();
    const waiting = readNodeResponse(new PassThrough(), 20, controller.signal);
    controller.abort();
    await assert.rejects(waiting, { name: "AbortError" });
});
