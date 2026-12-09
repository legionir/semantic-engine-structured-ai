"use strict";

/*
| Console behaviour — the shared conversation sheet on a phone (F1-5 / C3-9)
|
| Runs inside ui.test.js after the conversations group (Alpha and Beta are
| registered there). On a narrow screen the switcher opens the same sheet
| Home uses for its chats: grouped by what each conversation needs, with
| a search, the one on screen checked; picking a row switches to it.
*/

const assert = require("assert");
const path = require("path");
const { pathToFileURL } = require("url");
const harness = require("../harness");
const { waitFor } = require("../../helpers/wait-for");


function line(projectId, fields = {}) {

    return {
        project_id: projectId, status: "idle", task: null, background: false,
        pending_approvals: 0, queue_length: 0, queue_paused: false, messages: 0, ...fields
    };
}


module.exports = async function ConversationSheet({ test, console_ }) {

    const { state } = await import(pathToFileURL(path.join(harness.PUBLIC_DIR, "app", "store.js")).href);
    const { setCurrentProject } = await import(pathToFileURL(path.join(harness.PUBLIC_DIR, "app", "projects-controller.js")).href);

    const trigger = () => document.querySelector("#conversationTabs .conversation-switch-trigger");
    const sheet = () => document.querySelector(".s-sheet-backdrop");
    const original = window.matchMedia;
    const narrow = query => ({ matches: /max-width/.test(query), media: query, addEventListener() {}, removeEventListener() {} });

    await test("a phone opens the shared conversation sheet: groups, search, current checked; a pick switches", async () => {

        setCurrentProject("prj-a", { force: true });
        console_.send({
            type: "conversations",
            conversations: [
                line(null),
                line("prj-a", { status: "running", messages: 1 }),
                line("prj-b", { status: "running", messages: 1, pending_approvals: 1, task: "ship it" })
            ]
        });
        await waitFor(() => trigger(), { label: "the switcher" });

        window.matchMedia = narrow;
        globalThis.matchMedia = narrow;

        try {
            trigger().dispatch("click");
            await waitFor(() => sheet(), { label: "the sheet opening" });

            assert.equal(document.querySelector("#conversationTabs .conversation-menu"), null, "no drop-down on a phone");
            assert.ok(sheet().querySelector(".chat-sheet-search"), "the sheet has the search");
            const groups = [...sheet().querySelectorAll(".chat-sheet-group")].map(node => node.textContent);
            assert.deepEqual(groups, ["NEEDS YOU", "RUNNING"]);

            const rows = [...sheet().querySelectorAll(".s-row")];
            const alpha = rows.find(row => /Alpha/.test(row.textContent));
            const beta = rows.find(row => /Beta/.test(row.textContent));
            assert.ok(alpha.querySelector(".s-row-current"), "the one on screen is checked");
            assert.match(beta.textContent, /awaiting approval/);
            assert.match(beta.textContent, /ship it/);

            const search = sheet().querySelector(".chat-sheet-search");
            search.value = "beta";
            search.dispatch("input");
            assert.equal(alpha.closest(".chat-sheet-item").hidden, true, "search filters the rows");

            beta.dispatch("click");
            await waitFor(() => !sheet(), { label: "the sheet closing" });
            await waitFor(() => state.currentProjectId === "prj-b", { label: "the switch" });
        } finally {
            window.matchMedia = original;
            globalThis.matchMedia = original;
        }
    });
};
