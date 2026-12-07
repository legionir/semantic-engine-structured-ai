"use strict";

/*
| Console behaviour — the Execution header during a stream (M5-2 / U2)
|
| Runs inside ui.test.js after execution-card. With the Execution modal
| open, each streamed event moves its header and progress without a
| reopen: agents and calls from the tree, "done/steps" from the plan, and
| the progress bar from the plan steps and the calls in flight.
*/

const assert = require("assert");
const { waitFor } = require("../../helpers/wait-for");


module.exports = async function ExecutionSubtitle({ test, card, console_ }) {

    const subtitle = () => card.execSummary().textContent.trim();
    const bar = () => document.querySelector(".modal.execution-modal .execution-progress-bar");
    const tool = (type, id, extra = {}) => console_.send({
        type, id, name: "fs_read", agent: "main_agent", graph_id: "graph_sub", iteration: 1,
        call_key: `main_agent|graph_sub|${id}`, ...extra
    });

    await test("the Execution subtitle and progress follow the stream while the modal is open", async () => {

        console_.send({ type: "run:start", task: "stream the header" });
        console_.send({ type: "run:status", status: "running" });

        /* opens the modal and keeps it open for the rest of the test */
        assert.match(subtitle(), /^1 agent · 0 calls/);

        tool("tool:start", "s1", { arguments_preview: "{}" });
        await waitFor(() => /1 agent · 1 call\b/.test(subtitle()), { label: "one call in the header" });

        tool("tool:start", "s2", { arguments_preview: "{}" });
        await waitFor(() => /1 agent · 2 calls/.test(subtitle()), { label: "two calls in the header" });

        console_.send({ type: "plan:updated", plan: { exists: true, objective: "Ship", steps: 4, done: 1, blocked: 0, phases: [] } });
        await waitFor(() => /2 calls · 1\/4 done$/.test(subtitle()), { label: "the plan in the header" });
        await waitFor(() => bar() && bar().getAttribute("title") === "Task queue progress: 25% (1/4 steps)", { label: "the plan progress bar" });

        tool("tool:end", "s1", { success: true, duration_ms: 5 });
        tool("tool:end", "s2", { success: false, duration_ms: 5, error: "nope" });
        await waitFor(() => /1 agent · 2 calls · 1 failed · 1\/4 done$/.test(subtitle()), { label: "a failed call in the header" });
        await waitFor(() => /Task queue progress: 48% \(1\/4 steps\)/.test(bar()?.getAttribute("title") || ""),
            { label: "finished calls move the bar inside the open step" });

        console_.send({ type: "plan:updated", plan: { exists: true, objective: "Ship", steps: 4, done: 3, blocked: 1, phases: [] } });
        await waitFor(() => /3\/4 done · 1 blocked$/.test(subtitle()), { label: "done and blocked steps in the header" });
        await waitFor(() => /\(3\/4 steps\)/.test(bar()?.getAttribute("title") || ""), { label: "the bar follows a plan-only event" });

        console_.send({ type: "run:status", status: "done" });
    });
};
