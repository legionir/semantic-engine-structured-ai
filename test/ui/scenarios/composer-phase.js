"use strict";

/*
| Console behaviour — the composer's phase (C3-2 / U8)
|
| Runs inside ui.test.js after the conversations group. The composer form
| carries one of idle | sending | running | stopping (data-phase). After
| Stop, whichever way the run ends (completed, failed or cancelled), the
| composer is idle again in well under a second: on the run:status event
| itself, with no timer.
*/

const assert = require("assert");
const path = require("path");
const { pathToFileURL } = require("url");
const harness = require("../harness");
const { waitFor } = require("../../helpers/wait-for");


module.exports = async function ComposerPhase({ test, console_ }) {

    const form = () => document.getElementById("taskForm");
    const run = () => document.getElementById("runButton");
    const box = () => document.getElementById("task");
    const phase = () => form().dataset.phase;

    for (const ending of ["completed", "failed", "cancelled"]) {

        await test(`composer: Stop → stopping, then idle within 1 s when the run ends ${ending}`, async () => {

            box().value = "";
            box().dispatch("input");
            console_.send({ type: "run:status", status: "running" });
            await waitFor(() => phase() === "running", { label: "the running phase" });

            console_.reply("POST /api/cancel", { cancelled: true });
            for (const id of ["prj-a", "prj-b"]) console_.reply(`POST /api/projects/${id}/cancel`, { cancelled: true });

            assert.equal(run().textContent, "Stop");
            run().dispatch("click");
            await waitFor(() => phase() === "stopping", { label: "the stopping phase" });
            assert.equal(run().textContent, "Stopping…");
            assert.equal(run().disabled, true, "no second Stop while one is on its way");

            const stopped = Date.now();
            console_.send({ type: "run:status", status: ending });
            await waitFor(() => phase() === "idle", { label: `idle after ${ending}` });

            assert.ok(Date.now() - stopped < 1000, "back to idle in under a second");
            assert.notEqual(run().textContent, "Stopping…");
        });
    }

    await test("composer: a message on its way is the sending phase", async () => {

        console_.send({ type: "run:status", status: "idle" });
        await waitFor(() => phase() === "idle", { label: "idle" });

        const { state, touch } = await import(pathToFileURL(path.join(harness.PUBLIC_DIR, "app", "store.js")).href);

        state.submitting = true;
        touch("composer");
        await waitFor(() => phase() === "sending", { label: "the sending phase" });

        state.submitting = false;
        touch("composer");
        await waitFor(() => phase() === "idle", { label: "idle again" });
    });
};
