"use strict";

/*
| Console behaviour — every project keeps its own page (plan items 1–13)
|
| Runs inside ui.test.js after the conversations group, against the
| console it booted: Alpha (prj-a) and Beta (prj-b) are registered there.
| A is running and B is idle; moving between them must never carry A's
| run, clock, typed message, attachments, options or open blocks into B,
| and coming back to A gives all of them back.
*/

const assert = require("assert");
const path = require("path");
const { pathToFileURL } = require("url");
const harness = require("../harness");


const tick = () => new Promise(resolve => setTimeout(resolve, 0));

const byId = id => document.getElementById(id);

const app = name => import(pathToFileURL(path.join(harness.PUBLIC_DIR, "app", name)).href);


module.exports = async function ProjectSwitch({ test, console_ }) {

    const { state } = await app("store.js");
    const { setCurrentProject } = await app("projects-controller.js");

    state.taskScopeMode = "current";
    state.taskProjectIds = [];

    const startedA = Date.now() - 42000;

    /* A: a running turn with a streaming bubble, an open block and a draft */
    async function openRunningA() {

        setCurrentProject("prj-a", { force: true });
        await tick();

        console_.snapshot({
            project_id: "prj-a",
            status: "running",
            started_at: new Date(startedA).toISOString(),
            messages: [{ role: "user", kind: "message", content: "build A", turn_id: "turn-a" }],
            conversations: []
        });
        await tick();
    }

    await test("leaving a running project shows nothing of its run before the next snapshot arrives", async () => {

        await openRunningA();

        assert.equal(state.status, "running");
        assert.equal(byId("statusText").textContent, "running");

        state.waiting = { since: Date.now(), agent: "main_agent", text: "partial answer" };

        setCurrentProject("prj-b");

        /* no snapshot for B yet */
        assert.equal(state.status, "idle", "the run status is not carried over");
        assert.equal(state.startedAt, null, "nor its clock");
        assert.equal(state.stopPending, false);
        assert.equal(state.waiting, null, "nor the streaming bubble");
        assert.equal(state.queue, null);
        assert.equal(state.plan, null);
        assert.equal(state.projectLoading, true);
        assert.equal(byId("statusText").textContent, "loading…", "the pill says it is loading");
        assert.equal(byId("runButton").dataset.mode, "run", "no Stop under the thumb");
        assert.equal(byId("runButton").disabled, true, "nothing can be sent before B is known");
        assert.equal(byId("runButton").textContent, "Loading…");
        assert.match(byId("chat").textContent, /Loading the conversation/);

        console_.snapshot({ project_id: "prj-b", status: "idle", messages: [], conversations: [] });
        await tick();

        assert.equal(state.projectLoading, false);
        assert.equal(byId("statusText").textContent, "idle");
        assert.equal(byId("runButton").textContent, "Run task");
    });

    await test("a snapshot without a start time never borrows the previous project's clock", async () => {

        await openRunningA();
        assert.equal(state.startedAt, startedA);

        setCurrentProject("prj-b");
        console_.snapshot({ project_id: "prj-b", status: "running", messages: [], conversations: [] });
        await tick();

        assert.equal(state.status, "running");
        assert.ok(state.startedAt > startedA + 30000, "B's clock starts at B, not at A's start");

        console_.send({ type: "run:status", status: "idle", project_id: "prj-b" });
        await tick();
    });

    await test("the typed message, attachments, options and open blocks stay with their project", async () => {

        await openRunningA();

        byId("task").value = "half-written for A";
        byId("task").dispatch("input");
        state.attachments = [{ file: { name: "a.txt" }, uploaded: new Map() }];
        state.composerPlanMode = true;
        state.editingQueueItem = "q-1";
        state.discussionDraft = "debate A";
        state.openExecutionKeys.add("turn-a");
        byId("taskEffort").value = "high";

        setCurrentProject("prj-b");
        console_.snapshot({ project_id: "prj-b", status: "idle", messages: [], conversations: [] });
        await tick();

        assert.equal(byId("task").value, "", "A's text is not offered in B");
        assert.equal(state.attachments.length, 0, "nor its attachments");
        assert.equal(state.composerPlanMode, false, "nor plan mode");
        assert.equal(state.editingQueueItem, null, "nor the queued message being edited");
        assert.equal(state.discussionDraft, "", "nor the discussion draft");
        assert.equal(state.openExecutionKeys.has("turn-a"), false);
        assert.equal(byId("taskEffort").value, "inherit");

        byId("task").value = "B's own words";
        byId("task").dispatch("input");

        setCurrentProject("prj-a");
        console_.snapshot({
            project_id: "prj-a",
            status: "running",
            started_at: new Date(startedA).toISOString(),
            messages: [{ role: "user", kind: "message", content: "build A", turn_id: "turn-a" }],
            conversations: []
        });
        await tick();

        assert.equal(byId("task").value, "half-written for A", "A's text comes back");
        assert.equal(state.attachments.length, 1, "with its attachment");
        assert.equal(state.attachments[0].file.name, "a.txt");
        assert.equal(state.composerPlanMode, true, "plan mode");
        assert.equal(state.editingQueueItem, "q-1");
        assert.equal(state.discussionDraft, "debate A");
        assert.equal(state.openExecutionKeys.has("turn-a"), true, "the block opened in A is open again");
        assert.equal(byId("taskEffort").value, "high");
        assert.equal(state.startedAt, startedA, "and A's own clock");

        assert.equal(console_.storage["structured-ai.taskDraft:prj-a"], "half-written for A");
        assert.equal(console_.storage["structured-ai.taskDraft:prj-b"], "B's own words", "each draft survives a reload");

        /* leave A clean for the next test */
        byId("task").value = "";
        byId("task").dispatch("input");
        state.attachments = [];
        state.composerPlanMode = false;
        state.editingQueueItem = null;
        state.discussionDraft = "";
        byId("taskEffort").value = "inherit";
        delete console_.storage["structured-ai.taskDraft:prj-b"];
    });

    await test("a message sent from A and answered after the move to B leaves B alone", async () => {

        setCurrentProject("prj-a", { force: true });
        console_.snapshot({ project_id: "prj-a", status: "idle", messages: [], conversations: [] });
        await tick();

        const realFetch = global.fetch;
        let answer = null;

        global.fetch = (url, options) => {
            if (url === "/api/projects/prj-a/tasks" && options?.method === "POST") {
                return new Promise(resolve => { answer = resolve; });
            }
            return realFetch(url, options);
        };

        try {
            byId("task").value = "slow task for A";
            byId("taskForm").dispatch("submit");
            await tick();
            assert.ok(answer, "the task is in flight");

            setCurrentProject("prj-b");
            console_.snapshot({ project_id: "prj-b", status: "idle", messages: [], conversations: [] });
            await tick();

            byId("task").value = "B draft";
            byId("task").dispatch("input");

            answer({ ok: true, status: 200, json: async () => ({ accepted: true }) });
            await tick();
            await tick();

            assert.equal(state.status, "idle", "B does not turn Running for A's task");
            assert.equal(state.startedAt, null, "and gets no clock");
            assert.equal(state.activeProjectId, null);
            assert.equal(byId("task").value, "B draft", "B's box is not emptied by A's send");
            assert.ok(!state.messages.some(message => /Project · Alpha/.test(message.content || "")), "no A label in B");
        } finally {
            global.fetch = realFetch;
        }

        byId("task").value = "";
        byId("task").dispatch("input");
    });

    await test("late session response cannot overwrite a returning project generation", async () => {
        const { refreshSession } = await app("history-controller.js");
        setCurrentProject("prj-a", { force: true });
        const realFetch = global.fetch;
        let finish;
        global.fetch = (url, options) => url === "/api/sessions/old?projectId=prj-a"
            ? new Promise(resolve => { finish = resolve; }) : realFetch(url, options);
        try {
            const pending = refreshSession("old");
            assert.ok(finish);
            setCurrentProject("prj-b");
            setCurrentProject("prj-a");
            console_.snapshot({ project_id: "prj-a", status: "idle", messages: [], session: { id: "new" }, conversations: [] });
            finish({ ok: true, status: 200, json: async () => ({ session: { id: "old", messages: [{ role: "user", content: "late dialog" }] } }) });
            await pending;
            assert.equal(state.session?.id, "new");
            assert.ok(!state.messages.some(message => message.content === "late dialog"));
        } finally {
            global.fetch = realFetch;
        }
    });

    await test("a send from A that fails after the move goes back to A's draft, not B's box", async () => {

        setCurrentProject("prj-a", { force: true });
        console_.snapshot({ project_id: "prj-a", status: "idle", messages: [], conversations: [] });
        await tick();

        const realFetch = global.fetch;
        let answer = null;

        global.fetch = (url, options) => {
            if (url === "/api/projects/prj-a/tasks" && options?.method === "POST") {
                return new Promise(resolve => { answer = resolve; });
            }
            return realFetch(url, options);
        };

        try {
            byId("task").value = "will fail for A";
            byId("taskForm").dispatch("submit");
            await tick();

            setCurrentProject("prj-b");
            console_.snapshot({ project_id: "prj-b", status: "idle", messages: [], conversations: [] });
            await tick();

            answer({ ok: false, status: 500, json: async () => ({ error: "runtime offline" }) });
            await tick();
            await tick();

            assert.equal(byId("task").value, "", "B's box stays empty");
            assert.equal(console_.storage["structured-ai.taskDraft:prj-a"], "will fail for A", "the words wait in A");
        } finally {
            global.fetch = realFetch;
        }

        setCurrentProject("prj-a");
        console_.snapshot({ project_id: "prj-a", status: "idle", messages: [], conversations: [] });
        await tick();

        assert.equal(byId("task").value, "will fail for A", "and come back with A");

        byId("task").value = "";
        byId("task").dispatch("input");
    });
};
