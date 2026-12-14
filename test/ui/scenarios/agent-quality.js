"use strict";

/*
| Console behaviour — agent quality (roadmap P3-03, P3-05, P3-08, P3-09)
|
|   - a task sent with Plan first carries plan_mode; the plan banner
|     approves it with a turn without plan_mode, or revises it with one;
|   - the run's cost (and its cap) and the goal verdict beside the composer;
|   - Changes lists the tasks, shows one diff, reverts it and offers
|     "Revert anyway" on a conflict;
|   - Review draws the findings and turns the selected ones into a task.
*/

const assert = require("assert");


module.exports = async function AgentQuality({ test, backdrops, console_ }) {

    const byId = id => document.getElementById(id);
    const settle = async (rounds = 8) => { for (let i = 0; i < rounds; i++) await new Promise(r => setTimeout(r, 0)); };
    const modal = () => backdrops().at(-1);
    const button = (root, label) => [...root.querySelectorAll("button")].find(item => item.textContent.trim().startsWith(label));
    const posts = pattern => console_.posted.filter(item => item.method !== "GET" && pattern.test(item.url));
    const close = async () => { modal().querySelector(".modal-close")?.dispatch("click"); await settle(); };

    console_.send({ type: "run:status", status: "idle" });

    await test("Plan mode in approval selector sends plan_mode, the message as goal, and the cap with the task", async () => {

        console_.reply("POST /api/tasks", { __status: 202, body: { ok: true } });

        assert.equal(byId("taskGoal"), null, "separate taskGoal input is removed");
        const runOptions = byId("runOptions");
        assert.ok(runOptions.contains(byId("taskEffort")) && runOptions.contains(byId("taskMaxCost")), "Effort and Cap $ share one row");
        assert.ok(runOptions.contains(byId("chatFormatToggle")), "the Raw toggle is one of the Options");

        const previousMode = byId("approvalMode").value;
        const approvalPostsBefore = posts(/^\/api\/approval-mode$/).length;
        byId("approvalMode").value = "plan";
        byId("approvalMode").dispatch("change");
        assert.equal(posts(/^\/api\/approval-mode$/).length, approvalPostsBefore, "plan mode does not post to /api/approval-mode");

        byId("taskMaxCost").value = "0.5";
        byId("task").value = "add a cache";
        byId("taskForm").dispatch("submit");
        await settle();

        const body = posts(/^\/api\/tasks$/).at(-1).body;
        assert.equal(body.task, "add a cache");
        assert.equal(body.plan_mode, true);
        assert.equal(body.goal, "add a cache");
        assert.equal(body.max_cost_usd, 0.5);
        assert.equal(byId("approvalMode").value, previousMode, "plan mode belongs to one task");
        assert.equal(byId("taskMaxCost").value, "0.5", "the cap stays");
        byId("taskMaxCost").value = "";

        console_.send({ type: "run:status", status: "idle" });
        await settle();
    });

    await test("the plan banner approves without plan mode and revises with it", async () => {

        console_.send({ type: "run:start", run_id: "r-plan" });
        console_.send({ type: "run:status", status: "planned", plan_mode: true, turn_id: "t-1" });
        await settle();

        const banner = byId("planApproval");
        assert.match(banner.textContent, /The plan is ready for your approval/);

        const before = posts(/^\/api\/tasks$/).length;
        button(banner, "Approve and run").dispatch("click");
        await settle();

        const approve = posts(/^\/api\/tasks$/);
        assert.equal(approve.length, before + 1);
        assert.match(approve.at(-1).body.task, /The plan is approved/);
        assert.equal(approve.at(-1).body.plan_mode, undefined, "the approved turn may change the project");
        assert.equal(banner.textContent.trim(), "");

        console_.send({ type: "run:status", status: "idle" });
        console_.send({ type: "run:status", status: "done", plan_mode: true });
        await settle();

        const field = banner.querySelector("input");
        field.value = "use Redis instead";
        field.dispatch("input");
        button(banner, "Revise").dispatch("click");
        await settle();

        const revise = posts(/^\/api\/tasks$/).at(-1).body;
        assert.equal(revise.task, "Revise the plan: use Redis instead");
        assert.equal(revise.plan_mode, true);

        console_.send({ type: "run:status", status: "idle" });
        await settle();
    });

    await test("the running cost is not shown; a stop at the cost cap and the goal verdict are", async () => {

        console_.send({ type: "run:start", run_id: "r-cost" });
        console_.send({ type: "run:cost", cost_usd: 0.0123, max_cost_usd: 0.05, prompt_tokens: 2000, completion_tokens: 500, requests: 2, unpriced_models: ["auto-switch"] });
        await settle();

        assert.equal(byId("runNote").textContent.trim(), "", "no cost figure");
        assert.equal(byId("runCost"), null);

        console_.send({ type: "run:cost_cap", cost_usd: 0.051, max_cost_usd: 0.05 });
        console_.send({ type: "run:goal", goal: "tests pass", met: false, reason: "2 failing", outcome: "continue" });
        await settle();

        assert.match(byId("runNote").textContent, /stopped at the \$0\.05 cost cap/);
        assert.match(byId("runNote").textContent, /goal: not yet/);
        assert.doesNotMatch(byId("runNote").textContent, /0\.051/);

        console_.send({ type: "run:start", run_id: "r-next" });
        await settle();
        assert.equal(byId("runNote").textContent.trim(), "", "a new run starts clean");
    });

    await test("Changes opens on the newest task and reviews it file by file: diff, accept, reject, conflict", async () => {

        const patch = [
            "diff --git a/edit.txt b/edit.txt",
            "index 1..2 100644",
            "--- a/edit.txt",
            "+++ b/edit.txt",
            "@@ -1,2 +1,2 @@",
            " same",
            "-before",
            "+after",
            "diff --git a/new.txt b/new.txt",
            "new file mode 100644",
            "--- /dev/null",
            "+++ b/new.txt",
            "@@ -0,0 +1 @@",
            "+fresh",
            ""
        ].join("\n");
        const files = decisions => [
            { status: "M", path: "edit.txt", added: 1, removed: 1, decision: decisions["edit.txt"] || "pending" },
            { status: "A", path: "new.txt", added: 1, removed: 0, decision: decisions["new.txt"] || "pending" }
        ];

        console_.reply("GET /api/snapshots", { enabled: true, runs: [
            { run_id: "run-8", before: "c", after: "d", created_at: new Date().toISOString() },
            { run_id: "run-7", before: "a", after: "b", created_at: new Date(Date.now() - 60000).toISOString() }
        ] });
        console_.reply("GET /api/snapshots/run-8", { run_id: "run-8", finished: true, files: [], patch: "", truncated: false });
        console_.reply("GET /api/snapshots/run-7", { run_id: "run-7", finished: true, files: files({}), patch, truncated: false });

        byId("taskChangesButton").dispatch("click");
        await settle();

        const view = modal();
        const tabs = [...view.querySelectorAll(".changes-run")];
        assert.equal(tabs.length, 2);
        assert.equal(tabs[0].getAttribute("aria-selected"), "true", "the newest task is open at once");
        assert.match(view.textContent, /This task changed no file/);

        tabs[1].dispatch("click");
        await settle();

        const stats = [...view.querySelectorAll(".stat-card strong")].map(node => node.textContent);
        assert.deepEqual(stats, ["2", "+2", "−1"], "files, lines added, lines removed");
        const card = path => view.querySelector(`.change-card[data-path="${path}"]`);
        assert.match(card("edit.txt").querySelector(".decision-pill").textContent, /pending/);

        button(card("edit.txt"), "Show diff").dispatch("click");
        await settle();
        const lines = [...card("edit.txt").querySelectorAll(".diff-line")].map(line => `${line.classList[1]}:${line.querySelector(".diff-text").textContent}`);
        assert.deepEqual(lines, ["hunk:@@ -1,2 +1,2 @@", "ctx:same", "del:before", "add:after"], "only this file's diff");

        console_.reply("POST /api/snapshots/run-7/decision", { run_id: "run-7", reviews: { "new.txt": "accepted" } });
        button(card("new.txt"), "✓ Accept").dispatch("click");
        await settle();
        assert.deepEqual(posts(/\/decision$/).at(-1).body, { paths: ["new.txt"], decision: "accepted" });
        assert.match(card("new.txt").querySelector(".decision-pill").textContent, /accepted/);

        console_.reply("POST /api/snapshots/run-7/revert", { __status: 409, body: { reverted: false, conflicts: ["edit.txt"], code: "SNAPSHOT_CONFLICT", error: "1 file(s) changed again" } });
        button(card("edit.txt"), "✕ Reject").dispatch("click");
        await settle();
        assert.deepEqual(posts(/\/revert$/).at(-1).body, { paths: ["edit.txt"], force: false }, "one file is rejected, not the task");
        assert.match(card("edit.txt").textContent, /Changed again after the task/);

        console_.reply("POST /api/snapshots/run-7/revert", { reverted: true, run_id: "run-7", restored: ["edit.txt"], removed: [], conflicts: [] });
        console_.reply("GET /api/snapshots/run-7", { run_id: "run-7", finished: true, files: files({ "new.txt": "accepted", "edit.txt": "rejected" }), patch, truncated: false });
        button(card("edit.txt"), "Reject anyway").dispatch("click");
        await settle();
        assert.deepEqual(posts(/\/revert$/).at(-1).body, { paths: ["edit.txt"], force: true });
        assert.match(view.textContent, /Rejected: 1 restored, 0 removed/);
        assert.match(card("edit.txt").querySelector(".decision-pill").textContent, /rejected/);

        button(view, "Rejected").dispatch("click");
        await settle();
        assert.deepEqual([...view.querySelectorAll(".change-card")].map(node => node.dataset.path), ["edit.txt"], "the filter shows one decision");

        await close();
    });

    await test("delegations are counted steps of their block; a step that only answered draws no empty block", async () => {

        const step = (scope, iteration) => ({ turn_id: "turn-dlg", scope, agent: scope.replace(/#.*/, ""), iteration });
        const thinking = (scope, iteration) => ({ type: "session:message", message: { role: "assistant", kind: "thinking", content: `thinking ${scope} ${iteration}`, ...step(scope, iteration), at: Date.now() } });
        console_.send({ type: "session:message", message: { role: "user", kind: "message", content: "split it", turn_id: "turn-dlg", at: Date.now() } });
        console_.send({ type: "agent:iteration", ...step("main_agent", 1) });
        console_.send({ type: "agent:action", action: "delegate", ...step("main_agent", 1) });
        console_.send({ type: "delegation:start", parent: "main_agent", depth: 0, ...step("main_agent", 1), delegations: [
            { id: "d1", agent: "implementation", scope: "implementation#1", task: "write the parser" },
            { id: "d2", agent: "implementation", scope: "implementation#1.2", task: "write the printer" }
        ] });
        console_.send(thinking("main_agent", 1));
        await settle();

        const chat = byId("chat");
        const blockOf = key => chat.querySelector(`.turn-execution[data-execution-key="${key}"]`);
        const running = blockOf("turn-dlg|main_agent|1");
        assert.match(running.querySelector("summary").textContent, /2 delegations · 2 running/);
        assert.equal(running.open, true, "open while its sub-agents work");

        for (const [scope, id, duration] of [["implementation#1", "d1", 1500], ["implementation#1.2", "d2", 2600]]) {
            console_.send({ type: "agent:iteration", ...step(scope, 1) });
            console_.send({ type: "agent:action", action: "final", ...step(scope, 1) });
            console_.send(thinking(scope, 1));
            console_.send({ type: "delegation:end", id, agent: "implementation", success: true, duration_ms: duration, ...step("main_agent", 1) });
        }
        console_.send({ type: "agent:iteration", ...step("main_agent", 2) });
        console_.send({ type: "agent:action", action: "final", ...step("main_agent", 2) });
        console_.send(thinking("main_agent", 2));
        console_.send({ type: "session:message", message: { role: "assistant", kind: "response", content: "Both written.", turn_id: "turn-dlg", at: Date.now() } });
        await settle();

        const block = blockOf("turn-dlg|main_agent|1");
        assert.match(block.querySelector("summary").textContent, /2 delegations · 2\/2 done · 2\.6 s/, "side by side: the longest, not the sum");
        assert.deepEqual([...block.querySelectorAll(".step")].map(node => [node.classList[1], node.querySelector(".tool-chip").textContent, node.querySelector(".step-agent").textContent, node.querySelector(".step-detail").textContent]), [
            ["done", "delegate", "implementation#1", "write the parser"],
            ["done", "delegate", "implementation#1.2", "write the printer"]
        ]);
        assert.deepEqual([...chat.querySelectorAll('.turn-execution[data-turn-id="turn-dlg"]')].map(node => node.dataset.executionKey), ["turn-dlg|main_agent|1"], "no 0/0 block for the steps that only answered");
        assert.ok(![...chat.querySelectorAll(".turn-execution-count")].some(node => /0\/0/.test(node.textContent)));
    });

    await test("a turn's answer carries Copy, the files its task changed and Review; its tool calls are a timeline", async () => {

        console_.send({ type: "tool:start", id: "t1", name: "fs_write", turn_id: "turn-chg", agent: "main_agent", arguments_preview: "{\"path\": \"src/app.js\", \"content\": \"x\"}" });
        console_.send({ type: "tool:end", id: "t1", name: "fs_write", turn_id: "turn-chg", agent: "main_agent", success: true, duration_ms: 1200 });
        console_.send({ type: "tool:start", id: "t2", name: "shell", turn_id: "turn-chg", agent: "main_agent", arguments_preview: "{\"command\": \"npm test\"}" });
        console_.send({ type: "tool:end", id: "t2", name: "shell", turn_id: "turn-chg", agent: "main_agent", success: false, error: "exit 1", duration_ms: 300 });
        console_.send({ type: "run:snapshot", phase: "after", run_id: "run-9", turn_id: "turn-chg", files: 3, added: 12, removed: 4 });
        console_.send({ type: "session:message", message: { role: "user", kind: "message", content: "do it", turn_id: "turn-chg", at: Date.now() } });
        console_.send({ type: "session:message", message: { role: "assistant", kind: "response", content: "Done.", turn_id: "turn-chg", at: Date.now() } });
        await settle();

        const chat = byId("chat");
        const block = [...chat.querySelectorAll(".turn-execution")].at(-1);
        assert.match(block.querySelector("summary").textContent, /2 tool calls · 1\/2 done · 1 failed · 1\.5 s/);
        const steps = [...block.querySelectorAll(".step")];
        assert.deepEqual(steps.map(step => step.classList[1]), ["done", "failed"]);
        assert.match(steps[0].querySelector(".step-detail").textContent, /src\/app\.js/, "what the call worked on");
        assert.match(steps[1].querySelector(".step-detail").textContent, /npm test/);
        assert.match(steps[1].querySelector(".step-error").textContent, /exit 1/);
        assert.equal(steps[0].querySelector(".step-time").textContent, "1.2 s");

        const actions = [...chat.querySelectorAll(".turn-actions")].at(-1);
        const changed = actions.querySelector(".turn-changes");
        assert.match(changed.textContent, /3 files changed\s*\+12\s*−4/);
        assert.ok(actions.querySelector(".turn-review"));
        assert.ok(actions.querySelector(".turn-copy"));

        console_.reply("GET /api/snapshots", { enabled: true, runs: [{ run_id: "run-1", before: "a", after: "b" }, { run_id: "run-9", before: "c", after: "d" }] });
        console_.reply("GET /api/snapshots/run-9", { run_id: "run-9", finished: true, files: [], patch: "", truncated: false });
        changed.dispatch("click");
        await settle();
        const selected = modal().querySelector('.changes-run[aria-selected="true"]');
        assert.match(selected.textContent, /run-9/, "Changes opens on that turn's task");
        await close();
    });

    await test("Changes empty state names the folder it looked in and the switch behind it", async () => {

        console_.reply("GET /api/snapshots", { enabled: false, root: "/srv/other-project", runs: [] });
        byId("taskChangesButton").dispatch("click");
        await settle();

        const text = modal().textContent;
        assert.match(text, /No task has been recorded yet in \/srv\/other-project/, "the empty state says which folder was asked");
        assert.match(text, /RUN_SNAPSHOTS is off/, "and why nothing is being recorded");
        await close();
    });

    await test("plan U5: 600 events and a resumed snapshot keep a turn's steps and its changed-files button", async () => {

        let seq = 0;
        const events = [
            { type: "tool:start", id: "u5", name: "fs_write", turn_id: "turn-u5", agent: "main_agent", arguments_preview: "{\"path\": \"a.js\"}" },
            { type: "tool:end", id: "u5", name: "fs_write", turn_id: "turn-u5", agent: "main_agent", success: true, duration_ms: 10 },
            { type: "run:snapshot", phase: "after", run_id: "run-u5", turn_id: "turn-u5", files: 2, added: 5, removed: 1 }
        ].map(event => ({ seq: ++seq, ...event }));
        const messages = [
            { role: "user", kind: "message", content: "go", turn_id: "turn-u5", at: Date.now() },
            { role: "assistant", kind: "response", content: "Done.", turn_id: "turn-u5", at: Date.now() }
        ];
        console_.snapshot({ status: "idle", turns: 1, messages, events, approvals: [] });
        for (let index = 0; index < 600; index++) {
            console_.send({ seq: ++seq, type: "request:start", turn_id: "turn-other" });
        }
        console_.snapshot({ status: "idle", turns: 1, messages, events: [], events_since: seq, config_unchanged: true, approvals: [] });
        await settle();

        const chat = byId("chat");
        const steps = [...chat.querySelectorAll(".turn-execution")].at(-1).querySelectorAll(".step");
        assert.equal(steps.length, 1, "the turn's step survived the trim and the reconnect");
        const changed = [...chat.querySelectorAll(".turn-actions")].at(-1).querySelector(".turn-changes");
        assert.match(changed.textContent, /2 files changed/);
    });

    await test("Review draws the findings and fixes the selected ones", async () => {

        console_.reply("POST /api/review", {
            label: "the uncommitted changes",
            summary: "One risky change.",
            truncated: false,
            findings: [
                { severity: "low", file: "a.js", line: 3, title: "naming" },
                { severity: "high", file: "b.js", line: 9, title: "null check missing", suggestion: "guard it" }
            ]
        });
        console_.reply("POST /api/tasks", { __status: 202, body: { ok: true } });

        byId("reviewButton").dispatch("click");
        await settle();

        const view = modal();
        button(view, "Review").dispatch("click");
        await settle();

        assert.equal(posts(/^\/api\/review$/).at(-1).body.target, "diff");

        const findings = [...view.querySelectorAll(".finding")];
        assert.equal(findings.length, 2);
        assert.match(findings[0].textContent, /high/, "most severe first");
        assert.match(button(view, "Fix selected").textContent, /\(1\)/, "high findings are preselected");

        button(view, "Fix selected").dispatch("click");
        await settle();

        const task = posts(/^\/api\/tasks$/).at(-1).body.task;
        assert.match(task, /1\. \[high\] b\.js:9 — null check missing/);
        assert.doesNotMatch(task, /naming/);

        console_.send({ type: "run:status", status: "idle" });
        await settle();
    });

    await test("failed submitTask preserves the plan banner and keeps the Review modal open", async () => {

        console_.send({ type: "run:status", status: "done", plan_mode: true, turn_id: "t-fail" });
        await settle();

        const banner = byId("planApproval");
        assert.match(banner.textContent, /The plan is ready for your approval/);

        console_.reply("POST /api/tasks", { __status: 409, body: { error: "busy" } });
        button(banner, "Approve and run").dispatch("click");
        await settle();

        assert.match(banner.textContent, /The plan is ready for your approval/, "plan banner stays visible on rejected submit");

        console_.send({ type: "run:status", status: "idle" });
        await settle();

        console_.reply("POST /api/review", {
            label: "the uncommitted changes",
            summary: "One risky change.",
            truncated: false,
            findings: [{ severity: "high", file: "b.js", line: 9, title: "null check missing" }]
        });

        byId("reviewButton").dispatch("click");
        await settle();
        const view = modal();
        button(view, "Review").dispatch("click");
        await settle();

        button(view, "Fix selected").dispatch("click");
        await settle();

        assert.ok(modal(), "Review modal stays open when submitTask returns false");
        await close();
    });

    await test("tokens: a step's on its execution block, a reasoning-only step's on its reasoning, the turn's on its answer", async () => {

        const step = iteration => ({ turn_id: "turn-tok", scope: "main_agent", agent: "main_agent", iteration });
        const usage = (prompt, completion, extra = {}) => ({ prompt_tokens: prompt, completion_tokens: completion, cached_tokens: 0, estimated: false, ...extra });
        console_.send({ type: "session:message", message: { role: "user", kind: "message", content: "count tokens", turn_id: "turn-tok", at: Date.now() } });
        console_.send({ type: "tool:start", id: "tk1", name: "fs_read", ...step(1), arguments_preview: "{\"path\": \"a.txt\"}" });
        console_.send({ type: "tool:end", id: "tk1", name: "fs_read", ...step(1), success: true, duration_ms: 20 });
        console_.send({ type: "session:message", message: { role: "assistant", kind: "model", content: "{}", model: "m-1", ...step(1), usage: usage(12400, 380, { cached_tokens: 8000 }), at: Date.now() } });
        console_.send({ type: "session:message", message: { role: "assistant", kind: "thinking", content: "read it", model: "m-1", ...step(1), at: Date.now() } });
        console_.send({ type: "session:message", message: { role: "assistant", kind: "thinking", content: "now answer", model: "m-1", ...step(2), usage: usage(13000, 1200, { estimated: true }), at: Date.now() } });
        console_.send({ type: "session:message", message: { role: "assistant", kind: "response", content: "Done.", turn_id: "turn-tok", at: Date.now() } });
        await settle();

        const chat = byId("chat");
        const block = chat.querySelector('.turn-execution[data-execution-key="turn-tok|main_agent|1"]');
        const tokens = block.querySelector(".turn-execution-tokens");
        assert.equal(tokens.textContent, "12.4k in · 380 out");
        assert.match(tokens.title, /12,400 input, 8,000 of them cached · 380 output/);
        const thinking = [...chat.querySelectorAll(".bubble.thinking summary")].slice(-2).map(node => node.textContent);
        assert.doesNotMatch(thinking[0], / in · /, "the step with a block: its tokens are on the block, not twice");
        assert.match(thinking[1], /iteration 2 · ~13k in · 1\.2k out$/, "a step without a block: on its reasoning, ~ for estimated");
        const answer = [...chat.querySelectorAll(".answer .who")].at(-1);
        assert.match(answer.textContent, /m-1 · ~25\.4k in · 1\.6k out$/, "the answer: the whole turn");
        assert.match(answer.title, /this turn \(2 requests\)/);
        assert.match(answer.title, /1 of the requests estimated/);
    });

    await test("Usage (More): totals, by model / agent / day / requests, and a CSV of the requests", async () => {

        /* a still clock: Refresh asks for the same range again */
        const realNow = Date.now;
        const now = realNow();
        Date.now = () => now;
        try {
            await usageModal();
        } finally {
            Date.now = realNow;
            while (backdrops().length) await close();
        }
    });

    async function usageModal() {

        byId("usageButton").dispatch("click");
        await settle();
        const asked = console_.posted.filter(item => /^\/api\/(projects\/[^/]+\/)?usage\?since=\d+$/.test(item.url)).at(-1);
        assert.ok(asked, "it asks the usage of the conversation on screen");
        const since = Number(asked.url.split("since=")[1]);
        assert.ok(Math.abs(Date.now() - 7 * 24 * 3600 * 1000 - since) < 60000, "7 days by default");
        const records = [
            { at: Date.now() - 1000, agent: "main_agent", model: "m-1", run_id: "r1", prompt_tokens: 12400, completion_tokens: 380, cached_tokens: 8000, estimated: false, duration_ms: 2100, ttfb_ms: 500 },
            { at: Date.now() - 2000, agent: "reviewer", model: "m-2", run_id: null, prompt_tokens: 5000, completion_tokens: 900, cached_tokens: 0, estimated: true, duration_ms: 900, ttfb_ms: 1000 }
        ];
        const group = (key, name, list) => ({
            [key]: name,
            requests: list.length,
            prompt_tokens: list.reduce((a, r) => a + r.prompt_tokens, 0),
            completion_tokens: list.reduce((a, r) => a + r.completion_tokens, 0),
            cached_tokens: list.reduce((a, r) => a + r.cached_tokens, 0),
            estimated: list.filter(r => r.estimated).length,
            ttfb_median_ms: list.length ? list.map(r => r.ttfb_ms).sort((a, b) => a - b)[Math.floor(list.length / 2)] : null
        });
        console_.reply(asked.url, {
            project_id: "p", retention_days: 90, since, until: Date.now(), truncated: false, records,
            totals: group("x", "all", records),
            by_model: [group("model", "m-1", [records[0]]), group("model", "m-2", [records[1]])],
            by_agent: [group("agent", "main_agent", [records[0]]), group("agent", "reviewer", [records[1]])],
            by_source: [],
            by_day: [group("day", "2026-11-25", records)]
        });
        button(modal(), "Refresh").dispatch("click");
        await settle();

        const view = modal();
        assert.match(view.textContent, /Usage/);
        const meters = [...view.querySelectorAll(".usage-meters .system-meter")].map(node => [...node.children].map(child => child.textContent.trim()).join(" "));
        assert.match(meters[0], /Requests 2 1 estimated/);
        assert.match(meters[1], /Input 17\.4k 8k cached/);
        assert.match(meters[2], /Output 1\.3k/);
        assert.doesNotMatch(view.textContent, /\$|cost|price/i, "tokens only, never a price");
        const rows = () => [...view.querySelectorAll(".usage-table tbody tr")].map(row => [...row.children].map(cell => cell.textContent.trim()));
        assert.deepEqual(rows()[0], ["m-1", "1", "12.4k", "380", "8k", "0.5 s"]);
        assert.match(rows()[1][0], /m-2 · ~1/, "an estimated group is marked");

        button(view, "By agent").dispatch("click");
        await settle();
        assert.deepEqual(rows().map(row => row[0].split(" ")[0]), ["main_agent", "reviewer"]);
        button(view, "Requests").dispatch("click");
        await settle();
        assert.match(rows()[1].join(" "), /reviewer · outside a task m-2 ~5k ~900/);

        /* Export CSV: one row per request, tokens only */
        const made = [];
        const realCreate = URL.createObjectURL;
        URL.createObjectURL = blob => { made.push(blob); return "blob:usage"; };
        try {
            button(view, "Export CSV").dispatch("click");
        } finally {
            URL.createObjectURL = realCreate;
        }
        assert.equal(made.length, 1);
        const csv = (await made[0].text()).trim().split("\n");
        assert.equal(csv[0], "time,project,run_id,turn_id,agent,role,model,input_tokens,output_tokens,cached_tokens,estimated,duration_ms,input_by_section");
        assert.match(csv[2], /,reviewer,,m-2,5000,900,0,yes,900,$/);

        const before = console_.posted.length;
        button(view, "30 days").dispatch("click");
        await settle();
        const ranged = console_.posted.slice(before).find(item => /\/usage\?since=/.test(item.url));
        assert.ok(Math.abs(Date.now() - 30 * 24 * 3600 * 1000 - Number(ranged.url.split("since=")[1])) < 60000, "a range asks again");
    }
};
