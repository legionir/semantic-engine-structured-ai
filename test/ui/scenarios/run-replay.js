"use strict";

/*
| Console behaviour — Retry, Resume and the per-project payload
| (review #10, #11, #12) and the home page's deep links (review #21)
|
| Runs inside ui.test.js after the run outcome card, against the console it
| booted.
*/

const assert = require("assert");
const path = require("path");
const { pathToFileURL } = require("url");
const harness = require("../harness");
const { waitFor } = require("../../helpers/wait-for");


module.exports = async function RunReplay({ test, console_ }) {

    const load = file => import(pathToFileURL(path.join(harness.PUBLIC_DIR, "app", file)).href);
    const composer = await load("composer-controller.js");
    const payloads = await load("run-payload.js");
    const deepLink = await load("deep-link.js");
    const { state, touch } = await load("store.js");

    const field = () => document.getElementById("task");
    const card = () => document.getElementById("runOutcome")?.querySelector(".run-outcome");
    const taskPosts = () => console_.posted.filter(request => request.method === "POST" && /\/tasks$/.test(request.url));
    const settleRun = status => {
        console_.send({ type: "run:status", status: "done" });
        console_.send({ type: "run:start", task: "x" });
        if (status === "cancelled") console_.send({ type: "run:error", message: "stopped", cancelled: true });
        else console_.send({ type: "run:error", message: "boom", cancelled: false });
        console_.send({ type: "run:status", status });
    };

    await test("a run's payload is kept per project and only once the server accepted it (review #12)", async () => {

        console_.send({ type: "run:status", status: "done" });
        /* an earlier group left a refusal for the workspace's task route */
        const accept = { __status: 202, body: { ok: true } };
        console_.reply("POST /api/tasks", accept);
        if (state.currentProjectId) console_.reply(`POST /api/projects/${encodeURIComponent(state.currentProjectId)}/tasks`, accept);

        field().value = "build the parser";
        assert.strictEqual(await composer.submitTask("build the parser", undefined, {}), true);
        assert.strictEqual(payloads.lastRunPayloadFor()?.task, "build the parser");

        console_.send({ type: "run:status", status: "done" });

        const url = taskPosts()[taskPosts().length - 1].url;
        console_.reply(`POST ${url}`, { __status: 500, body: { error: "nope" } });
        try {
            field().value = "refused one";
            assert.strictEqual(await composer.submitTask("refused one", undefined, {}), false);
        } finally {
            console_.reply(`POST ${url}`, accept);
        }
        assert.strictEqual(payloads.lastRunPayloadFor()?.task, "build the parser", "a refused POST keeps the real last run");
        assert.strictEqual(field().value, "refused one", "the refused text comes back to the box");
        field().value = "";

        /* another project on screen: its card must not offer this one's task */
        const here = state.currentProjectId || null;
        state.currentProjectId = "some-other-project";
        try {
            assert.strictEqual(payloads.lastRunPayloadFor(), null);
            settleRun("failed");
            touch("composer");
            assert.ok(card(), "the failed card shows");
            assert.strictEqual(card().querySelector(".run-outcome-action"), null, "no Retry with another project's payload");
            assert.strictEqual(await composer.retryLastRun(), false);
        } finally {
            state.currentProjectId = here;
        }
        assert.strictEqual(payloads.lastRunPayloadFor()?.task, "build the parser");
    });

    await test("Retry resends the failed run and keeps what the operator is typing (review #10)", async () => {

        settleRun("failed");
        const before = taskPosts().length;
        field().value = "half-typed next idea";

        const action = card().querySelector(".run-outcome-action");
        assert.match(action.textContent, /Retry/);
        action.dispatch("click");

        await waitFor(() => taskPosts().length === before + 1, { label: "the retry POST" });
        await waitFor(() => !state.submitting, { label: "the retry settling" });
        assert.strictEqual(taskPosts()[before].body.task, "build the parser");
        assert.strictEqual(field().value, "half-typed next idea", "the draft is not erased");
        field().value = "";
    });

    await test("Resume continues the stopped conversation instead of restarting the task (review #11)", async () => {

        settleRun("cancelled");
        const before = taskPosts().length;

        const action = card().querySelector(".run-outcome-action");
        assert.match(action.textContent, /Resume/);
        assert.match(card().textContent, /Resume continues from there/);
        action.dispatch("click");

        await waitFor(() => taskPosts().length === before + 1, { label: "the resume POST" });
        await waitFor(() => !state.submitting, { label: "the resume settling" });
        const sent = taskPosts()[before].body.task;
        assert.notStrictEqual(sent, "build the parser", "not the same task from scratch");
        assert.match(sent, /^Your previous turn was stopped before it finished\./);
        assert.match(sent, /conversation above/);
        assert.match(sent, /The task you were working on: build the parser/);
        assert.strictEqual(payloads.lastRunPayloadFor()?.task, "build the parser", "a second Resume continues the same task");
        console_.send({ type: "run:status", status: "done" });
    });

    await test("/console?open=… acts once and leaves the other parameters (review #21)", () => {

        assert.strictEqual(deepLink.deepLinkOf("?open=terminal"), "terminal");
        assert.strictEqual(deepLink.deepLinkOf("?project=prj-a&open=files"), "files");
        assert.strictEqual(deepLink.deepLinkOf("?open=new-project"), "new-project");
        assert.strictEqual(deepLink.deepLinkOf("?open=new-task"), "new-task");
        assert.strictEqual(deepLink.deepLinkOf("?open=llm-settings"), "llm-settings", "Home's Connect a model (F1-2)");
        assert.strictEqual(deepLink.deepLinkOf("?open=toString"), null, "only the named actions");

        const where = { pathname: location.pathname, search: location.search };
        try {
            history.replaceState(null, "", "/console?project=p-1&open=new-task");
            field().blur?.();
            assert.strictEqual(deepLink.applyDeepLink(), "new-task");
            assert.strictEqual(document.activeElement, field(), "New task focuses the task box");
            assert.strictEqual(location.search, "?project=p-1", "the open parameter is consumed, project stays");
            assert.strictEqual(deepLink.applyDeepLink(), null, "a reload does not act again");

            history.replaceState(null, "", "/console?open=bogus");
            assert.strictEqual(deepLink.applyDeepLink(), null);
            assert.strictEqual(location.search, "", "an unknown action is dropped too");
        } finally {
            history.replaceState(null, "", `${where.pathname}${where.search}`);
        }
    });
};
