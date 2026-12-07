"use strict";

/*
| Plan U6: right-to-left text is laid out right to left beyond the chat
| bubbles too: the discussion transcript, the plan's steps, the history and
| the conversation switcher. The same rule as the bubbles (more RTL letters
| than LTR ones) decides.
*/

const assert = require("assert");
const path = require("path");
const { pathToFileURL } = require("url");
const harness = require("../harness");

const load = name => import(pathToFileURL(path.join(harness.PUBLIC_DIR, "app", name)).href);

const PERSIAN = "نوشتن تست برای فایل config";
const ENGLISH = "write the tests for the parser";


module.exports = async function DirectionViews({ test }) {

    const { render, html } = await load("dom.js");
    const draw = vnode => {
        const host = document.createElement("div");
        render(vnode, host);
        return host;
    };

    await test("plan U6: discussion, plan steps, history and conversation names take the text's direction", async () => {

        const { Discussion } = await load("discussion-view.js");
        const discussion = draw(html`<${Discussion} state=${{ discussion: {
            task: PERSIAN,
            status: "finished",
            rounds: [{ round: 1, messages: [{ persona: "a", persona_name: "A", round: 1, content: PERSIAN }, { persona: "b", round: 1, content: ENGLISH }] }],
            observer_decisions: [{ round: 1, decision: "FINISH", open_points: [{ topic: PERSIAN }] }]
        } }} />`);
        assert.equal(discussion.querySelector(".discussion-task").getAttribute("dir"), "rtl");
        const bodies = [...discussion.querySelectorAll(".discussion-message-body")];
        assert.deepEqual(bodies.map(node => node.getAttribute("dir")), ["rtl", "ltr"]);
        assert.equal(discussion.querySelector(".discussion-observer p").getAttribute("dir"), "rtl");

        const { Plan } = await load("plan-view.js");
        const plan = draw(html`<${Plan} plan=${{ exists: true, objective: PERSIAN, phases: [{ id: "p1", title: PERSIAN, status: "in_progress", steps: [
            { id: "1", title: PERSIAN, status: "pending", evidence: ENGLISH },
            { id: "2", title: ENGLISH, status: "pending" }
        ] }] }} />`);
        assert.equal(plan.querySelector(".plan-objective").getAttribute("dir"), "rtl");
        assert.deepEqual([...plan.querySelectorAll(".plan-step-title")].map(node => node.getAttribute("dir")), ["rtl", "ltr"]);
        assert.equal(plan.querySelector(".plan-evidence").getAttribute("dir"), "ltr");

        const { Sessions } = await load("history-view.js");
        const history = draw(html`<${Sessions}
            history=${{ sessions: [{ id: "s1", title: PERSIAN, updated_at: 1 }, { id: "s2", title: ENGLISH, updated_at: 2 }], current: null }}
            onOpen=${() => {}}
        />`);
        const names = [...history.querySelectorAll(".session .name")];
        assert.deepEqual(names.map(node => [node.textContent, node.getAttribute("dir")]).sort(), [[ENGLISH, "ltr"], [PERSIAN, "rtl"]].sort());

        const { ConversationTabs } = await load("conversation-tabs-view.js");
        const tabs = draw(html`<${ConversationTabs}
            state=${{
                currentProjectId: "p-fa",
                conversations: [{ project_id: "p-fa", status: "idle", messages: 1 }, { project_id: "p-en", status: "running", messages: 1 }],
                projects: [{ id: "p-fa", name: "پروژهٔ من" }, { id: "p-en", name: "My project" }],
                attention: new Set(),
                conversationMenuOpen: true
            }}
            onSelect=${() => {}}
            onToggle=${() => {}}
        />`);
        const tabNames = [...tabs.querySelectorAll(".tab-name")].map(node => [node.textContent, node.getAttribute("dir")]);
        assert.ok(tabNames.some(([text, dir]) => /پروژه/.test(text) && dir === "rtl"), JSON.stringify(tabNames));
        assert.ok(tabNames.some(([text, dir]) => /My project/.test(text) && dir === "ltr"), JSON.stringify(tabNames));
    });

    await test("the phase being developed starts open — never always the first", async () => {

        const { Plan } = await load("plan-view.js");
        const open = plan => [...plan.querySelectorAll(".plan-phase")].map(node => node.open);
        const step = (id, status) => ({ id, title: `step ${id}`, status });
        const phase = (id, status, steps) => ({ id, title: `phase ${id}`, status, steps: steps || [] });

        /* a step in progress opens its phase, even when it is not the first */
        const during = draw(html`<${Plan} plan=${{ exists: true, phases: [
            phase("p1", "done", [step("1", "done")]),
            phase("p2", "pending", [step("2", "done"), step("3", "in_progress")]),
            phase("p3", "pending", [step("4", "pending")])
        ] }} />`);
        assert.deepEqual(open(during), [false, true, false]);

        /* a phase whose own status is in_progress opens, steps aside */
        const phaseRunning = draw(html`<${Plan} plan=${{ exists: true, phases: [
            phase("p1", "done"),
            phase("p2", "in_progress"),
            phase("p3", "pending")
        ] }} />`);
        assert.deepEqual(open(phaseRunning), [false, true, false]);

        /* nothing in progress: the first phase that is not done opens */
        const untouched = draw(html`<${Plan} plan=${{ exists: true, phases: [
            phase("p1", "done"),
            phase("p2", "pending"),
            phase("p3", "pending")
        ] }} />`);
        assert.deepEqual(open(untouched), [false, true, false]);

        /* all done: the first phase opens as the overview */
        const finished = draw(html`<${Plan} plan=${{ exists: true, phases: [
            phase("p1", "done"),
            phase("p2", "done")
        ] }} />`);
        assert.deepEqual(open(finished), [true, false]);
    });
};
