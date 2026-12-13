"use strict";

/*
| Console behaviour — Usage "This conversation", cancelled requests (M5-5)
| and the model requests of each execution node (M5-2)
|
| Runs inside ui.test.js after usage-this-run.
| - "This conversation" is a range: it asks the usage log for the turns of
|   the conversation on screen (turn_ids on the query), from its first
|   message; cancelled requests are counted apart from failed ones.
| - Every agent node of the execution tree shows its model, layer, how
|   many requests it sent (failed / cancelled apart) and their tokens.
*/

const assert = require("assert");
const { waitFor } = require("../../helpers/wait-for");


module.exports = async function UsageConversation({ test, backdrops, card, console_ }) {

    const byId = id => document.getElementById(id);
    const modal = () => backdrops().at(-1);
    const button = (root, label) => [...root.querySelectorAll("button")].find(item => item.textContent.trim() === label);
    const usageAsks = () => console_.posted.filter(item => /\/usage\?since=\d+/.test(item.url));
    const meters = () => modal().querySelector(".usage-meters")?.textContent || "";
    const closeAll = async () => {
        while (backdrops().length) {
            modal().querySelector(".modal-close")?.dispatch("click");
            await new Promise(resolve => setTimeout(resolve, 0));
        }
    };

    await test("Usage CSV separates spreadsheet text, CSV escaping, and numeric cells", async () => {
        const { usageCsv } = await import("../../../web/public/app/usage-csv.mjs");
        const csv = usageCsv([{
            at: 0, project_id: "project,one", run_id: "run-1", turn_id: "turn-1",
            agent: 'Agent "A"', role: "\rrole", model: "  -preview", prompt_tokens: 50,
            completion_tokens: "unknown", cached_tokens: 0, estimated: false,
            duration_ms: 10, sections: { "@heading": 2 }
        }]);
        assert.equal(csv.split("\n")[1],
            `1970-01-01T00:00:00.000Z,"project,one",run-1,turn-1,"Agent ""A""","'\rrole",'  -preview,50,,0,no,10,'@heading:2`);
    });

    await test("Usage: This conversation asks for the turns on screen and counts cancelled apart from failed", async () => {

        const started = Date.now() - 5 * 60 * 1000;

        console_.send({ type: "run:start", task: "usage per conversation", run_id: "run-conv" });
        console_.send({ type: "session:message", message: { role: "user", kind: "message", content: "first", turn_id: "turn-c1", at: started } });
        console_.send({ type: "session:message", message: { role: "assistant", kind: "response", content: "ok", turn_id: "turn-c1", at: started + 1000 } });
        console_.send({ type: "session:message", message: { role: "user", kind: "message", content: "second", turn_id: "turn-c2", at: started + 2000 } });

        byId("usageButton").dispatch("click");

        try {
            await waitFor(() => usageAsks().length > 0 && modal()?.querySelector(".usage-toolbar"), { label: "the Usage modal" });

            const range = button(modal(), "This conversation");
            assert.ok(range, "This conversation is one of the ranges");
            assert.equal(range.getAttribute("aria-checked"), "false");

            const before = usageAsks().length;
            range.dispatch("click");
            await waitFor(() => usageAsks().length > before, { label: "the conversation's usage request" });

            const url = usageAsks().at(-1).url;
            const since = Number(/since=(\d+)/.exec(url)[1]);
            const turns = /&turn_ids=([^&]*)$/.exec(url)[1].split(",");
            assert.deepEqual(turns.slice(-2), ["turn-c1", "turn-c2"], "the conversation's turns, newest last");
            assert.equal(new Set(turns).size, turns.length, "each turn once");
            assert.ok(since <= started && since > started - 5 * 60 * 1000, "from just before its first message");

            console_.reply(url, {
                retention_days: 90, truncated: false, scan_truncated: true,
                records: [
                    { at: started + 3000, agent: "main_agent", model: "m-1", run_id: "run-conv", turn_id: "turn-c2", cancelled: true, outcome: "aborted", prompt_tokens: 0, completion_tokens: 0 },
                    { at: started + 2500, agent: "main_agent", model: "m-1", run_id: "run-conv", turn_id: "turn-c2", failed: true, outcome: "http 429", prompt_tokens: 0, completion_tokens: 0 },
                    { at: started + 1500, agent: "main_agent", model: "m-1", run_id: "run-conv", turn_id: "turn-c1", prompt_tokens: 1200, completion_tokens: 80 }
                ],
                totals: { requests: 3, prompt_tokens: 1200, completion_tokens: 80, cached_tokens: 0, estimated: 0, failed: 1, cancelled: 1 },
                by_model: [], by_agent: [], by_source: [], by_day: []
            });
            await waitFor(() => button(modal(), "Refresh"), { label: "the first conversation load to settle" });
            button(modal(), "Refresh").dispatch("click");

            await waitFor(() => /Requests\s*3/.test(meters()), { label: "the conversation's totals" });
            assert.match(modal().textContent, /Totals, tables, and CSV cover only the scanned subset/);
            assert.match(meters(), /1 failed \(429\/timeout\)/);
            assert.match(meters(), /1 cancelled/);
            assert.equal(button(modal(), "This conversation").getAttribute("aria-checked"), "true");

            button(modal(), "Requests").dispatch("click");
            await waitFor(() => modal().querySelector(".usage-cancelled"), { label: "the cancelled request's row" });
            const rows = [...modal().querySelectorAll(".usage-table tbody tr")].map(row => row.textContent);
            assert.match(rows[0], /cancelled/);
            assert.doesNotMatch(rows[0], /aborted/, "a Stop reads as cancelled");
            assert.match(rows[1], /http 429/);
        } finally {
            await closeAll();
        }
    });

    await test("Execution: each agent node shows its model, layer, requests and tokens", () => {

        console_.send({ type: "run:start", task: "count requests per node", run_id: "run-nodes" });
        console_.send({ type: "agent:start", agent: "main_agent", scope: "main_agent", depth: 0 });
        console_.send({ type: "agent:start", agent: "implementation", scope: "implementation#1", depth: 1, parent: "main_agent", parent_scope: "main_agent" });

        console_.send({ type: "request:start", agent: "main_agent", scope: "main_agent", role: "MAIN", model: "big-model" });
        console_.send({ type: "request:end", agent: "main_agent", scope: "main_agent", role: "MAIN", outcome: "answered", model: "big-model", prompt_tokens: 12000, completion_tokens: 900 });
        console_.send({ type: "request:start", agent: "main_agent", scope: "main_agent", role: "MAIN", model: "big-model" });
        console_.send({ type: "request:end", agent: "main_agent", scope: "main_agent", role: "MAIN", outcome: "aborted" });

        console_.send({ type: "request:start", agent: "implementation", scope: "implementation#1", role: "L2", model: "small-model" });
        console_.send({ type: "request:end", agent: "implementation", scope: "implementation#1", role: "L2", outcome: "http 500" });

        /* a request outside the tree (a direct chat) adds no node */
        console_.send({ type: "request:end", agent: "reviewer", scope: "reviewer", outcome: "answered", prompt_tokens: 5, completion_tokens: 1 });

        const nodes = [...card.tree().querySelectorAll(".node")];
        const text = name => nodes.find(node => node.querySelector(".node-name")?.textContent === name)?.querySelector(".node-head").textContent || "";

        assert.match(text("main_agent"), /big-model/);
        assert.match(text("main_agent"), /MAIN/);
        assert.match(text("main_agent"), /2 requests \(1 cancelled\)/);
        assert.match(text("main_agent"), /12\.?0?k in · 900 out/i);

        assert.match(text("implementation"), /small-model/);
        assert.match(text("implementation"), /L2/);
        assert.match(text("implementation"), /1 request \(1 failed\)/);

        assert.ok(!nodes.some(node => node.querySelector(".node-name")?.textContent === "reviewer"), "no node for a request outside the run");
    });
};
