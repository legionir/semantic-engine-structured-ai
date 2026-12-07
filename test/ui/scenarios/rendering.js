"use strict";

/*
| Reactive console — drawing from the store and keeping what the operator did
|
| Runs inside reactive.test.js, in order, against the console it booted:
| a test here may rely on what an earlier group left on the page.
*/

const assert = require("assert");
const path = require("path");
const harness = require("../harness");

const APP = path.join(harness.PUBLIC_DIR, "app");


module.exports = async function Rendering({ test, console_, settle, byId, card, requests }) {

    await test("a view that throws shows a notice in its panel and the others keep drawing", async () => {
        const { pathToFileURL } = require("url");
        const dom = await import(pathToFileURL(path.join(APP, "dom.js")).href);
        const store = await import(pathToFileURL(path.join(APP, "store.js")).href);
        const broken = document.createElement("div");
        const healthy = document.createElement("div");
        let fail = true;
        let draws = 0;
        const quiet = console.error;
        console.error = () => {};
        try {
            const stopBroken = dom.mount(broken, () => {
                if (fail) throw new Error("bad event");
                return dom.html`<p class="ok">fine again</p>`;
            }, ["history"]);
            const stopHealthy = dom.mount(healthy, () => dom.html`<span>${++draws}</span>`, ["history"]);
            assert.ok(broken.querySelector(".view-error"), "the broken panel says so");
            assert.equal(healthy.textContent, "1");
            store.touch("history");
            assert.equal(healthy.textContent, "2", "the other panel keeps drawing");
            fail = false;
            store.touch("history");
            assert.ok(broken.querySelector(".ok"), "the next good render replaces the notice");
            stopBroken();
            stopHealthy();
        } finally {
            console.error = quiet;
        }
    });

    await test("a discussion reads the same watched live or reopened from storage", async () => {
        const { pathToFileURL } = require("url");
        const load = file => import(pathToFileURL(path.join(APP, file)).href);
        const [dom, store, model, view] = await Promise.all([
            load("dom.js"), load("store.js"), load("discussion-model.js"), load("discussion-view.js")
        ]);

        const live = store.createState();
        const events = [
            { type: "discussion:start", id: "d1", task: "pick a db", personas: ["a", "b"], max_rounds: 3 },
            { type: "discussion:message", round: 1, persona: "a", persona_name: "Alice", content: "postgres" },
            { type: "discussion:message", round: 1, persona: "b", persona_name: "Bob", content: "sqlite" },
            { type: "discussion:observer", round: 1, decision: "CONTINUE", open_points: [{ topic: "no agreement", disagreeing: [] }] },
            { type: "discussion:message", round: 2, persona: "a", persona_name: "Alice", content: "postgres, with reasons" },
            { type: "discussion:observer", round: 2, decision: "FINISH", open_points: [] },
            { type: "discussion:finish", total_rounds: 2, hit_max_rounds: false,
                final_report: { summary: "use postgres", agreed_points: ["postgres"], unresolved: [], next_steps: [{ order: 1, layer: "L1", action: "migrate" }] } }
        ];
        for (const event of events) model.reduceDiscussion(live, event);

        /* the stored form lists decisions before rounds; the reading order must not follow it */
        const stored = store.createState();
        stored.discussion = {
            id: "d1", status: "done", task: "pick a db", personas: ["a", "b"], max_rounds: 3,
            total_rounds: 2, hit_max_rounds: false,
            observer_decisions: [
                { round: 1, decision: "CONTINUE", open_points: [{ topic: "no agreement", disagreeing: [] }] },
                { round: 2, decision: "FINISH", open_points: [] }
            ],
            rounds: [
                { round: 2, messages: [{ persona: "a", persona_name: "Alice", content: "postgres, with reasons", round: 2 }] },
                { round: 1, messages: [
                    { persona: "a", persona_name: "Alice", content: "postgres", round: 1 },
                    { persona: "b", persona_name: "Bob", content: "sqlite", round: 1 }
                ] }
            ],
            final_report: { summary: "use postgres", agreed_points: ["postgres"], unresolved: [], next_steps: [{ order: 1, layer: "L1", action: "migrate" }] }
        };

        const draw = state => {
            const container = document.createElement("div");
            dom.render(dom.h(view.Discussion, { state }), container);
            return container.textContent.replace(/\s+/g, " ").trim();
        };

        const watched = draw(live);
        assert.equal(draw(stored), watched);
        assert.ok(watched.indexOf("sqlite") < watched.indexOf("no agreement"), "a round's messages come before its decision");
        assert.ok(watched.indexOf("no agreement") < watched.indexOf("with reasons"), "and the decision before the next round");
        assert.match(watched, /use postgres/);
    });

    await test("a snapshot of 500 events is drawn once and quickly", async () => {
        const events = [];
        events.push({ type: "run:start", task: "big" });
        events.push({ type: "agent:start", agent: "main_agent", depth: 0 });
        for (let i = 0; i < 249; i++) {
            const call = { agent: "main_agent", graph_id: "g", iteration: 1, id: `c${i}`, name: "fs_read", wave: 0, call_key: `main_agent|g|c${i}` };
            events.push({ type: "tool:start", ...call, depends_on: [], arguments_preview: "{}" });
            events.push({ type: "tool:end", ...call, success: true, duration_ms: 3, result_preview: "{}" });
        }
        /* both modals open: the costly case, every view draws the snapshot */
        card.tree();
        card.log();
        const started = performance.now();
        console_.snapshot({ status: "idle", turns: 3, messages: [], events, approvals: [] });
        const elapsed = performance.now() - started;
        assert.ok(card.tree().querySelectorAll("button.tool").length >= 249, "every call is drawn");
        /* the old renderer redrew the tree per event; the budget is far above
           one render and far below 500 of them */
        if (process.env.UI_PERF) console.log(`       500-event snapshot: ${elapsed.toFixed(1)} ms`);
        assert.ok(elapsed < 1500, `took ${elapsed.toFixed(0)} ms`);
    });

    await test("the bottom bar is the one place that names the workspace: \"workspace <folder>\"", async () => {
        console_.snapshot({ status: "idle", turns: 0, messages: [], events: [], workspace: "/srv/st/main/projects/default/files", workspace_dir: "/srv/st/main" });
        await settle(5);
        assert.equal(byId("workspace").textContent, "workspace /srv/st/main");
        assert.equal(byId("activeProjectName").textContent, "default", "no project chosen: the default project");
        /* the More sheet repeats the bar on phones; anything else that says it is a leftover */
        const elsewhere = [...byId("projectBar").ownerDocument.querySelectorAll("button, [title], [aria-label]")]
            .filter(node => node.id !== "workspace")
            .filter(node => /workspace/i.test(`${node.tagName === "BUTTON" ? node.textContent : ""} ${node.getAttribute("title") || ""} ${node.getAttribute("aria-label") || ""}`));
        assert.deepEqual(elsewhere.map(node => node.id || node.className), [], "no other control says workspace");
    });

    await test("a reconnect's snapshot replaces the conversation instead of adding to it", async () => {
        const messages = [
            { role: "user", kind: "message", content: "hello", at: 1 },
            { role: "assistant", kind: "response", content: "hi there", at: 2 }
        ];
        const snapshot = { status: "idle", turns: 1, messages, events: [{ type: "session:message", message: messages[0] }] };
        console_.snapshot(snapshot);
        const first = byId("chat").querySelectorAll(".bubble").length;
        const firstBubble = byId("chat").querySelector(".bubble");
        assert.equal(first, 2, "session:message replay does not double the bubbles");
        console_.snapshot(snapshot);
        assert.equal(byId("chat").querySelectorAll(".bubble").length, 2, "the same snapshot again changes nothing");
        assert.equal(byId("chat").querySelector(".bubble"), firstBubble, "and keeps the same nodes");
    });

    await test("a replayed snapshot does not re-run what its events once asked for", async () => {
        const settingsBefore = requests(/^\/api\/settings$/).length;
        const sessionsBefore = requests(/\/api\/sessions\//).length;
        console_.snapshot({
            status: "idle",
            turns: 1,
            messages: [],
            events: [
                { type: "settings:changed" },
                { type: "session:switched", session: { id: "s-other", title: "x" } }
            ]
        });
        await settle();
        assert.equal(requests(/^\/api\/settings$/).length, settingsBefore, "settings are not reloaded");
        assert.equal(requests(/\/api\/sessions\//).length, sessionsBefore, "no session is loaded");
    });

    await test("a plan phase the operator folded stays folded while the plan updates", async () => {
        const plan = done => ({
            exists: true, objective: "o", steps: 2, done, blocked: 0,
            phases: [{ id: "P1", title: "Core", status: "in_progress", steps: [{ id: "P1.1", title: "a", status: done ? "done" : "pending" }] }]
        });
        console_.send({ type: "plan:update", plan: plan(0) });
        const phase = byId("plan").querySelector("details.plan-phase");
        assert.equal(phase.open, true, "an in-progress phase starts open");
        phase.open = false;
        console_.send({ type: "plan:update", plan: plan(1) });
        const after = byId("plan").querySelector("details.plan-phase");
        assert.equal(after, phase, "the same element is kept");
        assert.equal(after.open, false, "and it stays the way the operator left it");
        assert.match(after.textContent, /done/);
    });

    await test("a thinking bubble the operator closed stays closed as the chat grows", async () => {
        console_.send({ type: "session:message", message: { role: "assistant", kind: "thinking", agent: "main_agent", content: "pondering", at: Date.now() } });
        const thinking = [...byId("chat").querySelectorAll(".bubble details")].at(-1);
        thinking.open = false;
        console_.send({ type: "session:message", message: { role: "assistant", kind: "response", content: "done", at: Date.now() } });
        assert.equal(thinking.isConnected, true, "the bubble is not rebuilt");
        assert.equal(thinking.open, false);
    });

    await test("the chat follows new messages only when it is already at the bottom", async () => {
        const chat = byId("chat");
        Object.defineProperty(chat, "scrollHeight", { configurable: true, get: () => 5000 });
        Object.defineProperty(chat, "clientHeight", { configurable: true, get: () => 400 });
        chat.scrollTop = 1000;
        console_.send({ type: "session:message", message: { role: "assistant", kind: "response", content: "while reading above", at: Date.now() } });
        assert.equal(chat.scrollTop, 1000, "reading position is kept");
        chat.scrollTop = 4600;
        console_.send({ type: "session:message", message: { role: "assistant", kind: "response", content: "at the bottom", at: Date.now() } });
        assert.equal(chat.scrollTop, 5000, "the newest message is followed");
        delete chat.scrollHeight;
        delete chat.clientHeight;
    });

    /* plan P5: a streamed answer is shown in the waiting bubble as it is written */
    await test("a streamed answer appears in the waiting bubble and goes when the request ends", async () => {
        const chat = byId("chat");
        console_.send({ type: "request:start", agent: "main_agent", role: "MAIN", model: "slow-cpu-model" });
        const bubble = chat.querySelector(".pending");
        assert.ok(bubble, "the card shows from the request's start, title and all");
        assert.equal(bubble.querySelector(".partial").textContent, "",
            "before the stream says anything the window is empty");
        console_.send({ type: "model:delta", agent: "main_agent", role: "MAIN", reasoning: "Let me look", text: "" });
        assert.equal(chat.querySelector(".pending"), bubble, "the same card fills in, it is not rebuilt");
        assert.match(chat.querySelector(".pending .partial.reasoning").textContent, /Let me look/);
        console_.send({ type: "model:delta", agent: "main_agent", role: "MAIN", text: "{\"type\":\"final\",\"content\":\"سلام، the fix is" });
        console_.send({ type: "model:delta", agent: "main_agent", role: "MAIN", text: " ready\\n- tests pass" });
        const partial = chat.querySelector(".pending .partial");
        assert.equal(partial.textContent, "سلام، the fix is ready\n- tests pass", "the content field, not the JSON");
        assert.equal(partial.getAttribute("dir"), null, "no text direction (RTL dropped 2026-12-08)");
        assert.match(chat.querySelector(".pending .who").textContent, /slow-cpu-model · writing/);
        assert.equal(chat.querySelector(".pending"), bubble, "the bubble is updated, not rebuilt");
        console_.send({ type: "request:end", agent: "main_agent", role: "MAIN", outcome: "answered", duration_ms: 9000 });
        assert.equal(chat.querySelector(".pending"), null);
    });

    /* the preview used to switch to the raw JSON tail once 4000 characters had cut off the opening brace */
    await test("a long streamed action keeps its preview: the answer text, never the raw JSON tail", async () => {
        const chat = byId("chat");
        const send = text => console_.send({ type: "model:delta", agent: "main_agent", role: "MAIN", text });
        console_.send({ type: "request:start", agent: "main_agent", role: "MAIN", model: "luna" });
        send("{\"version\":\"1.0\",\"action\":\"tool_call\",\"tool_calls\":[{\"id\":\"c1\",\"name\":\"fs_write\",\"arguments\":{\"path\":\"a.json\",\"text\":\"");
        for (let i = 0; i < 12; i++) send("{\\\"version\\\":\\\"1.0\\\"},".repeat(40));
        assert.equal(chat.querySelector(".pending .partial").textContent, "", "a tool call being written shows no JSON");
        assert.match(chat.querySelector(".pending .who").textContent, /luna · writing/);
        assert.equal(chat.querySelector(".pending .call").textContent, "fs_write → a.json", "one line: tool → path");
        console_.send({ type: "request:end", agent: "main_agent", role: "MAIN", outcome: "answered", duration_ms: 1 });

        /* any other tool is the one line only, even when it carries a content or message field */
        console_.send({ type: "request:start", agent: "main_agent", role: "MAIN", model: "luna" });
        send("{\"version\":\"1.0\",\"action\":\"tool_call\",\"tool_calls\":[{\"id\":\"c1\",\"name\":\"fs_edit\",\"arguments\":{\"path\":\"src/app/main.js\",\"old_text\":\"a\",\"new_text\":\"b\",\"message\":\"edit it");
        assert.equal(chat.querySelector(".pending .partial").textContent, "", "fs_edit shows no arguments");
        assert.equal(chat.querySelector(".pending .call").textContent, "fs_edit → src/app/main.js");
        console_.send({ type: "request:end", agent: "main_agent", role: "MAIN", outcome: "answered", duration_ms: 1 });

        /* fs_write shows the content it is writing, under the same one line */
        console_.send({ type: "request:start", agent: "main_agent", role: "MAIN", model: "luna" });
        send("{\"version\":\"1.0\",\"action\":\"tool_call\",\"tool_calls\":[{\"id\":\"c1\",\"name\":\"fs_write\",\"arguments\":{\"path\":\"docs/notes.md\",\"content\":\"# Notes\\n{\\\"name\\\": 1}");
        assert.equal(chat.querySelector(".pending .call").textContent, "fs_write → docs/notes.md");
        assert.equal(chat.querySelector(".pending .partial").textContent, "# Notes\n{\"name\": 1}");
        console_.send({ type: "request:end", agent: "main_agent", role: "MAIN", outcome: "answered", duration_ms: 1 });

        console_.send({ type: "request:start", agent: "main_agent", role: "MAIN", model: "luna" });
        send("{\"version\":\"1.0\",\"action\":\"final\",\"response\":{\"type\":\"text\",\"content\":\"");
        for (let i = 0; i < 12; i++) send("line of the answer\\n".repeat(30));
        const partial = chat.querySelector(".pending .partial").textContent;
        assert.match(partial, /^line of the answer\nline of the answer/);
        assert.doesNotMatch(partial, /\\n|"action"/);
        console_.send({ type: "request:end", agent: "main_agent", role: "MAIN", outcome: "answered", duration_ms: 1 });
    });

    await test("plan U3: with 250 messages one tool event redraws fewer than 5 bubbles; 50 turns keep the DOM bounded", async () => {
        const { pathToFileURL } = require("url");
        const chatModule = await import(pathToFileURL(path.join(APP, "chat.js")).href);
        const messages = [];
        for (let turn = 0; turn < 125; turn++) {
            messages.push({ role: "user", kind: "message", content: `question ${turn} with **bold**`, turn_id: `t${turn}`, at: turn });
            messages.push({ role: "assistant", kind: "response", content: `answer ${turn}\n\n- one\n- two`, turn_id: `t${turn}`, at: turn });
        }
        console_.snapshot({ status: "running", turns: 125, messages, events: [], approvals: [] });
        await settle();
        const chat = byId("chat");
        assert.equal(chat.querySelectorAll(".bubble").length, 250);

        const before = chatModule.renderCounts.bubbles;
        console_.send({ type: "tool:start", id: "u3", name: "fs_read", turn_id: "t124", agent: "main_agent", arguments_preview: "{}" });
        await settle();
        const redrawn = chatModule.renderCounts.bubbles - before;
        assert.ok(redrawn < 5, `one tool event redrew ${redrawn} bubbles`);
        assert.ok(chat.querySelector(".turn-execution"), "the event is drawn");

        /* 50 more turns: nodes grow with the messages, not with the redraws */
        const perTurn = [];
        for (let turn = 125; turn < 175; turn++) {
            console_.send({ type: "session:message", message: { role: "user", kind: "message", content: `q${turn}`, turn_id: `t${turn}`, at: turn } });
            console_.send({ type: "tool:start", id: `c${turn}`, name: "fs_read", turn_id: `t${turn}`, agent: "main_agent", arguments_preview: "{}" });
            console_.send({ type: "tool:end", id: `c${turn}`, name: "fs_read", turn_id: `t${turn}`, agent: "main_agent", success: true, duration_ms: 1 });
            console_.send({ type: "session:message", message: { role: "assistant", kind: "response", content: `a${turn}`, turn_id: `t${turn}`, at: turn } });
            await settle();
            perTurn.push(chat.querySelectorAll("*").length);
        }
        const growth = perTurn.slice(1).map((count, index) => count - perTurn[index]);
        assert.ok(Math.max(...growth) === Math.min(...growth), `each turn adds the same nodes (${[...new Set(growth)].join(", ")})`);
        assert.equal(chat.querySelectorAll(".bubble").length, 350);
        console_.send({ type: "run:status", status: "idle" });
    });
};
