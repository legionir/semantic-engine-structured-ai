"use strict";

/*
| Console behaviour — Usage "This run" (M5-5 / RT-17)
|
| Runs inside ui.test.js after agent-quality. With a run on screen the
| Usage toolbar offers "This run": pressing it asks the usage log for that
| run only (run_id on the query, same range), shows that run's totals,
| and pressing "All runs" goes back to the whole range.
*/

const assert = require("assert");
const { waitFor } = require("../../helpers/wait-for");


module.exports = async function UsageThisRun({ test, backdrops, console_ }) {

    const byId = id => document.getElementById(id);
    const modal = () => backdrops().at(-1);
    const button = (root, label) => [...root.querySelectorAll("button")].find(item => item.textContent.trim() === label);
    const usageAsks = () => console_.posted.filter(item => /\/usage\?since=\d+/.test(item.url));
    const totals = (requests, prompt, completion) => ({
        requests, prompt_tokens: prompt, completion_tokens: completion, cached_tokens: 0, estimated: 0, failed: 0
    });
    const payload = (runId, requests, prompt, completion) => ({
        retention_days: 90, truncated: false,
        records: Array.from({ length: requests }, (_, index) => ({
            at: Date.now() - index, agent: "main_agent", model: "m-1", run_id: runId || `r-${index}`,
            prompt_tokens: prompt / requests, completion_tokens: completion / requests, cached_tokens: 0, estimated: false
        })),
        totals: totals(requests, prompt, completion),
        by_model: [], by_agent: [], by_source: [], by_day: []
    });

    await test("Usage: This run asks /usage with the run on screen's run_id, All runs drops it", async () => {

        const realNow = Date.now;
        const now = realNow();
        Date.now = () => now;

        try {
            console_.send({ type: "run:start", task: "count this run", run_id: "run-77" });

            byId("usageButton").dispatch("click");
            await waitFor(() => usageAsks().length > 0 && modal()?.querySelector(".usage-toolbar"), { label: "the Usage modal" });
            await waitFor(() => button(modal(), "Refresh"), { label: "the first load to settle" });

            const first = usageAsks().at(-1).url;
            assert.doesNotMatch(first, /run_id=/, "it opens on every run of the range");
            console_.reply(first, payload(null, 5, 50000, 5000));
            button(modal(), "Refresh").dispatch("click");
            await waitFor(() => /Requests\s*5/.test(modal().querySelector(".usage-meters")?.textContent || ""), { label: "the range totals" });

            const thisRun = modal().querySelector(".usage-this-run");
            assert.ok(thisRun, "a run is on screen: This run is offered");
            assert.equal(thisRun.textContent.trim(), "This run");
            assert.equal(thisRun.getAttribute("aria-pressed"), "false");

            const scoped = first + "&run_id=run-77";
            console_.reply(scoped, payload("run-77", 2, 3000, 400));
            const before = usageAsks().length;
            thisRun.dispatch("click");
            await waitFor(() => usageAsks().length > before, { label: "the run's usage request" });

            assert.equal(usageAsks().at(-1).url, scoped, "same range, the run's id on the query");
            await waitFor(() => /Requests\s*2/.test(modal().querySelector(".usage-meters")?.textContent || ""), { label: "the run's totals" });
            const pressed = modal().querySelector(".usage-this-run");
            assert.equal(pressed.textContent.trim(), "All runs");
            assert.equal(pressed.getAttribute("aria-pressed"), "true");

            const again = usageAsks().length;
            pressed.dispatch("click");
            await waitFor(() => usageAsks().length > again, { label: "the range's usage request" });
            assert.equal(usageAsks().at(-1).url, first, "All runs asks the whole range again");
            await waitFor(() => /Requests\s*5/.test(modal().querySelector(".usage-meters")?.textContent || ""), { label: "the range totals again" });
            assert.equal(modal().querySelector(".usage-this-run").textContent.trim(), "This run");
        } finally {
            Date.now = realNow;
            while (backdrops().length) {
                modal().querySelector(".modal-close")?.dispatch("click");
                await new Promise(resolve => setTimeout(resolve, 0));
            }
        }
    });

    await test("Usage: without a run on screen there is no This run button", async () => {

        console_.send({ type: "run:start", task: "no id run" });

        byId("usageButton").dispatch("click");
        try {
            await waitFor(() => modal()?.querySelector(".usage-toolbar"), { label: "the Usage modal" });
            assert.equal(modal().querySelector(".usage-this-run"), null);
        } finally {
            while (backdrops().length) {
                modal().querySelector(".modal-close")?.dispatch("click");
                await new Promise(resolve => setTimeout(resolve, 0));
            }
        }
    });
};
