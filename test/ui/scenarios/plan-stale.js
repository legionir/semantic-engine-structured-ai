"use strict";

/*
| Console behaviour — the stale plan badge (RT-13)
|
| plan:stale (files written that no open step names) marks the plan card
| and its summary "stale"; the next plan the run sends clears the mark.
*/

const assert = require("assert");
const { waitFor } = require("../../helpers/wait-for");


module.exports = async function PlanStale({ test, console_ }) {

    const planText = () => document.getElementById("plan").textContent;
    const summary = () => document.getElementById("planSummary").textContent;
    const plan = done => ({
        exists: true,
        objective: "Ship the cache",
        steps: 2,
        done,
        blocked: 0,
        phases: [{ id: "P1", title: "Cache", status: "in_progress", steps: [
            { id: "P1.1", title: "Write cache.js", status: done ? "done" : "pending" },
            { id: "P1.2", title: "Write docs", status: "pending" }
        ] }]
    });

    await test("plan:stale marks the plan stale until the next plan arrives (RT-13)", async () => {

        console_.send({ type: "plan:step_synced", step: "P1.1", status: "in_progress", plan: plan(0) });
        await waitFor(() => /Ship the cache/.test(planText()), { label: "the plan is drawn" });
        assert.equal(summary(), "0/2 done");
        assert.equal(document.querySelector("#plan .plan-stale"), null);

        console_.send({ type: "plan:stale", files: ["lib/store.js", "lib/index.js"], open_steps: 2 });
        await waitFor(() => Boolean(document.querySelector("#plan .plan-stale")), { label: "the stale badge" });
        assert.match(document.querySelector("#plan .plan-stale").textContent, /stale.*lib\/store\.js, lib\/index\.js/);
        assert.equal(summary(), "0/2 done · stale");

        console_.send({ type: "plan:step_synced", step: "P1.1", status: "done", plan: plan(1) });
        await waitFor(() => summary() === "1/2 done", { label: "the updated plan clears the mark" });
        assert.equal(document.querySelector("#plan .plan-stale"), null);
    });
};
