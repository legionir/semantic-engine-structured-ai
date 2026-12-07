"use strict";

/*
|--------------------------------------------------------------------------
| Empty answers say why (RT-17, RT-7/R43)
|--------------------------------------------------------------------------
|
| An answer with no content is classified, not reported as an unexplained
| parser failure: the length cap, reasoning without an answer, and a stream
| cut before any output each get their own reason, on the error and on the
| response:empty event. Text the parser cannot read stays an
| UNREADABLE_RESPONSE, so the correction path keeps working.
|--------------------------------------------------------------------------
*/

const assert = require("assert");
const path = require("path");

process.env.WORKSPACE_ROOT = process.env.WORKSPACE_ROOT || require("os").tmpdir();

const REPO = path.resolve(__dirname, "..", "..");

const context = require(path.join(REPO, "agent", "actions", "context"));
const { emptyAnswerError } = require(path.join(REPO, "agent", "actions", "EmptyAnswer"));
const { parseStructuredResponse } = require(path.join(REPO, "agent", "actions", "ActionParser"));

const emitted = [];
context.bind({ events: { emit: (type, payload) => emitted.push({ type, ...payload }) } });

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

const answer = (message, finishReason) => ({
    choices: [{ message: { role: "assistant", ...message }, finish_reason: finishReason }]
});


test("length: the token cap hit before any content", () => {
    emitted.length = 0;
    const error = emptyAnswerError(answer({ content: "" }, "length"));
    assert.equal(error.code, "EMPTY_ANSWER");
    assert.equal(error.model_response, true);
    assert.equal(error.details.finish_reason, "length");
    assert.match(error.details.empty_reason, /token limit/);
    assert.match(error.message, /empty answer: the answer hit its token limit/);
    assert.deepEqual(
        emitted.map(event => [event.type, event.finish_reason]),
        [["response:empty", "length"]]
    );
});

test("length wins over reasoning: a capped answer that only reasoned is a length case", () => {
    const error = emptyAnswerError(answer({ content: null, reasoning_content: "thinking..." }, "length"));
    assert.match(error.details.empty_reason, /token limit/);
    assert.equal(error.details.reasoning_chars, "thinking...".length);
});

test("reasoning-only: reasoning_content and no content", () => {
    emitted.length = 0;
    const reasoning = "Let me think about the files first.";
    const error = emptyAnswerError(answer({ content: "   ", reasoning_content: reasoning }, "stop"));
    assert.equal(error.code, "EMPTY_ANSWER");
    assert.equal(error.details.reasoning_chars, reasoning.length);
    assert.match(error.details.empty_reason, new RegExp(`only reasoning \\(${reasoning.length} chars\\)`));
    assert.equal(emitted[0].reasoning_chars, reasoning.length);
    assert.equal(emitted[0].content_chars, 0);
});

test("reasoning-only also reads the `reasoning` field some endpoints use", () => {
    const error = emptyAnswerError(answer({ content: null, reasoning: "abc" }, "stop"));
    assert.match(error.details.empty_reason, /only reasoning \(3 chars\)/);
});

test("stream-cut: no content, no reasoning, no finish reason", () => {
    emitted.length = 0;
    const error = emptyAnswerError(answer({ content: null }, null));
    assert.equal(error.code, "EMPTY_ANSWER");
    assert.equal(error.details.finish_reason, null);
    assert.equal(error.details.reasoning_chars, 0);
    assert.match(error.details.empty_reason, /stream ended before any output/);
    assert.equal(emitted[0].type, "response:empty");
});

test("a response with no choices at all is a stream cut, not a crash", () => {
    const error = emptyAnswerError({});
    assert.match(error.details.empty_reason, /stream ended/);
});

test("unreadable text is not empty: UNREADABLE_RESPONSE and no response:empty", () => {
    emitted.length = 0;
    const error = emptyAnswerError(answer({ content: "<<garbage>>" }, "stop"));
    assert.equal(error.code, "UNREADABLE_RESPONSE");
    assert.equal(error.details.rejected_response, "<<garbage>>");
    assert.equal(emitted.length, 0);
});

test("the parser throws the classified error for an empty answer", () => {
    assert.throws(
        () => parseStructuredResponse(answer({ content: "", reasoning_content: "hmm" }, "stop")),
        error => error.code === "EMPTY_ANSWER" && /only reasoning \(3 chars\)/.test(error.message)
    );
    assert.throws(
        () => parseStructuredResponse(answer({ content: null }, null)),
        error => error.code === "EMPTY_ANSWER" && /stream ended/.test(error.message)
    );
});


(async () => {

    let failed = 0;

    for (const { name, fn } of tests) {

        try {
            await fn();
            console.log(`  ok   ${name}`);
        } catch (error) {
            failed++;
            console.log(`  FAIL ${name}\n       ${error.stack}`);
        }
    }

    console.log(`\n${tests.length - failed}/${tests.length} passed`);
    process.exit(failed ? 1 : 0);

})();
