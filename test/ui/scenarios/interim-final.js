"use strict";

/*
| Console behaviour — the interim final answer and plan-only detection (RT-02)
|
| When the plan gate keeps a run going after the model answered final,
| run:interim_final carries that answer. The turn's execution block shows
| it in full as an "interim answer" step (not counted as a tool call), and
| the event log names it; run:plan_only_detected has a readable row too.
*/

const assert = require("assert");
const { waitFor } = require("../../helpers/wait-for");


module.exports = async function InterimFinal({ test, card, console_ }) {

    const chat = () => document.getElementById("chat");
    const settle = async (rounds = 8) => { for (let i = 0; i < rounds; i++) await new Promise(r => setTimeout(r, 0)); };

    await test("an interim final answer is delivered in full inside its turn's execution block (RT-02)", async () => {

        const turn = "turn-interim";
        const plan = "Step 1 is done.\nStep 2: write the tests.\nStep 3: wire the CLI.";

        console_.send({ type: "tool:start", id: "i1", name: "fs_write", turn_id: turn, scope: "main_agent", agent: "main_agent", iteration: 1, arguments_preview: "{\"path\": \"a.js\"}" });
        console_.send({ type: "tool:end", id: "i1", name: "fs_write", turn_id: turn, scope: "main_agent", agent: "main_agent", iteration: 1, success: true, duration_ms: 20 });
        console_.send({ type: "run:interim_final", turn_id: turn, scope: "main_agent", agent: "main_agent", iteration: 1, response: plan, open_steps: 2, attempt: 1 });
        console_.send({ type: "session:message", message: { role: "user", kind: "message", content: "do the plan", turn_id: turn, at: Date.now() } });
        console_.send({ type: "session:message", message: { role: "assistant", kind: "response", content: "All done.", turn_id: turn, at: Date.now() } });
        await settle();

        const blockOf = () => chat().querySelector(`.turn-execution[data-turn-id="${turn}"]`);
        await waitFor(() => Boolean(blockOf()), { label: "the turn's execution block" });
        const block = blockOf();
        const interim = block.querySelector(".step-interim");
        assert.ok(interim, "the interim answer is a step of the block");
        assert.equal(interim.textContent, plan, "the whole answer, line breaks and all");
        assert.match(block.querySelector("summary").textContent, /1 tool call · 1\/1 done/, "an interim answer is not counted as a call");
    });

    await test("the event log names an interim answer and a plan-only request (RT-02)", async () => {

        console_.send({ type: "run:plan_only_detected", task: "only write the plan", marker: "plan only" });
        console_.send({ type: "run:interim_final", agent: "main_agent", response: "the plan so far", open_steps: 3, attempt: 1 });

        await waitFor(() => /plan-only request: the run starts in plan mode/.test(card.log().textContent), { label: "plan-only row" });
        await waitFor(() => /interim answer, 3 open steps left: the plan so far/.test(card.log().textContent), { label: "interim row" });
    });

    await test("both events are visible in the first-page chat turn block (RT-14)", async () => {

        const turn = "turn-chat-both";
        const plan = "Chat plan line 1.\nChat plan line 2.";

        console_.send({ type: "run:plan_only_detected", turn_id: turn, task: "only write the plan", marker: "plan only" });
        console_.send({ type: "run:interim_final", turn_id: turn, scope: "main_agent", agent: "main_agent", iteration: 1, response: plan, open_steps: 1, attempt: 1 });
        console_.send({ type: "session:message", message: { role: "user", kind: "message", content: "plan please", turn_id: turn, at: Date.now() } });
        console_.send({ type: "session:message", message: { role: "assistant", kind: "response", content: "Done.", turn_id: turn, at: Date.now() } });
        await settle();

        const blockOf = () => chat().querySelector(`.turn-execution[data-turn-id="${turn}"]`);
        await waitFor(() => Boolean(blockOf()), { label: "chat turn block for both events" });
        const block = blockOf();
        const interim = block.querySelector(".step-interim");
        assert.ok(interim, "the interim answer is a chat step");
        assert.equal(interim.textContent, plan, "the whole interim answer in chat");
        assert.match(block.textContent, /plan-only request/, "the plan-only row is in chat");
    });
};
