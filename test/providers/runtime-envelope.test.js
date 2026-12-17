"use strict";

/*
| RT-12 adapter contract: Anthropic, Gemini and Bedrock take one top-level
| system block. Runtime envelopes (run_status, runtime_notice,
| sub_agent_results) leave the request builder as system messages, but
| these adapters keep them in the conversation as user turns: the cached
| system prefix stays byte-identical across turns, the envelope keeps its
| place, and the request never ends on an assistant turn.
*/

const assert = require("assert");
const path = require("path");

const REPO = path.resolve(__dirname, "..", "..");
const { wireMessage } = require(path.join(REPO, "agent", "prompt", "RuntimeRole"));
const { AnthropicProvider } = require(path.join(REPO, "agent", "providers", "AnthropicProvider"));
const { GeminiProvider } = require(path.join(REPO, "agent", "providers", "GeminiProvider"));
const { BedrockProvider } = require(path.join(REPO, "agent", "providers", "BedrockProvider"));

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

const SYSTEM = "You are the agent. Stable prefix.";

function conversation(counter) {
    return [
        { role: "system", content: SYSTEM },
        { role: "user", content: "fix the bug" },
        { role: "assistant", content: "{\"action\":\"tool_call\"}" },
        { role: "user", runtime: true, content: JSON.stringify({ type: "runtime_notice", notice: "plan_incomplete" }) },
        { role: "assistant", content: "{\"action\":\"final\"}" },
        { role: "user", runtime: true, content: JSON.stringify({ type: "sub_agent_results", results: ["fixture result"] }) },
        { role: "user", runtime: true, content: JSON.stringify({ type: "run_status", counter }) }
    ];
}

function bodyOf(Provider, method, counter) {
    const provider = new Provider({ baseUrl: "http://localhost:1", apiKey: "k", model: "m" });
    const prepared = provider.prepare({ model: "m", messages: conversation(counter).map(wireMessage) });
    return provider[method](prepared);
}

const text = value => JSON.stringify(value);

async function main() {

    const cases = [
        ["anthropic", AnthropicProvider, "shared", body => body.system, body => body.messages, m => m.role],
        ["gemini", GeminiProvider, "shared", body => body.systemInstruction, body => body.contents, m => m.role],
        ["bedrock", BedrockProvider, "body", body => body.system, body => body.messages, m => m.role]
    ];

    for (const [name, Provider, method, systemOf, turnsOf, roleOf] of cases) {

        await test(`${name}: runtime envelopes stay in the conversation as user turns`, () => {
            const first = bodyOf(Provider, method, 1);
            const second = bodyOf(Provider, method, 2);

            const system = text(systemOf(first));
            assert.ok(system.includes("Stable prefix"), "the real system prompt is the system block");
            assert.ok(!system.includes("runtime_notice") && !system.includes("run_status"), "no envelope in the system block");
            assert.equal(text(systemOf(first)), text(systemOf(second)), "the system prefix is byte-identical across turns");

            const wireRole = role => name === "gemini" && role === "assistant" ? "model" : role;
            const actual = body => turnsOf(body).map(m => [roleOf(m), (m.content || m.parts).map(part => part.text)]);
            const expected = counter => {
                const [user, call, notice, answer, results, status] = conversation(counter).slice(1);
                return [["user", [user.content]], [wireRole("assistant"), [call.content]],
                    ["user", [notice.content]], [wireRole("assistant"), [answer.content]],
                    ["user", [results.content, status.content]]];
            };
            assert.deepStrictEqual(actual(first), expected(1));
            assert.deepStrictEqual(actual(second), expected(2));
        });
    }

    await test("a plain (unmarked) system message still goes to the system block", () => {
        const provider = new AnthropicProvider({ baseUrl: "http://localhost:1", apiKey: "k", model: "m" });
        const body = provider.shared(provider.prepare({ model: "m", messages: [
            { role: "system", content: SYSTEM },
            { role: "system", content: "project context" },
            { role: "user", content: "hi" }
        ] }));
        assert.ok(text(body.system).includes("project context"));
    });

    const passed = results.filter(Boolean).length;
    console.log(`\n${passed}/${results.length} passed`);
    process.exit(passed === results.length ? 0 : 1);
}

main().catch(error => {
    console.error(error);
    process.exit(1);
});
