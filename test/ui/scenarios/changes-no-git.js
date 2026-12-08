"use strict";

/*
| Console behaviour — Changes in a project without git (C3-5 / B3)
|
| Runs inside ui.test.js after agent-quality. The server answers the
| Changes list with 200 {git:false} for a folder without a repository:
| the dialog shows a calm "Not a git repository" empty state (no error
| line), its button posts /api/snapshots/git-init, and the task list
| loads by itself once the repository exists.
*/

const assert = require("assert");
const { waitFor } = require("../../helpers/wait-for");


module.exports = async function ChangesNoGit({ test, backdrops, console_ }) {

    const byId = id => document.getElementById(id);
    const modal = () => backdrops().at(-1);
    const close = () => modal()?.querySelector(".modal-close")?.dispatch("click");

    await test("Changes without git: a calm empty state, Create repository, then the task list", async () => {

        console_.reply("GET /api/snapshots", { git: false, enabled: true, root: "/srv/plain", runs: [] });
        byId("taskChangesButton").dispatch("click");
        await waitFor(() => modal()?.querySelector(".changes-empty-git"), { label: "the no-git empty state" });

        const view = modal();
        const empty = view.querySelector(".changes-empty-git");
        assert.equal(empty.getAttribute("role"), "status", "an empty state, not an alert");
        assert.match(empty.querySelector("h3").textContent, /Not a git repository/);
        assert.match(empty.textContent, /\/srv\/plain/, "it names the folder");
        assert.equal(view.querySelector(".interrupted-error"), null, "no error line");

        console_.reply("POST /api/snapshots/git-init", { initialized: true, root: "/srv/plain" });
        console_.reply("GET /api/snapshots", { git: true, enabled: true, root: "/srv/plain", runs: [{ run_id: "run-g1", before: "a", after: "b" }] });
        console_.reply("GET /api/snapshots/run-g1", { git: true, run_id: "run-g1", finished: true, files: [], patch: "", truncated: false });

        view.querySelector(".changes-git-init").dispatch("click");
        await waitFor(() => modal()?.querySelector(".changes-run"), { label: "the task list after git init" });

        assert.ok(console_.posted.some(item => item.method === "POST" && item.url === "/api/snapshots/git-init"), "the button asked the server to create it");
        assert.equal(modal().querySelector(".changes-empty-git"), null, "the empty state is gone");
        assert.match(modal().querySelector(".changes-run").textContent, /run-g1/);
        close();
        await waitFor(() => !modal()?.querySelector(".changes-run"), { label: "the dialog closing" });
    });
};
