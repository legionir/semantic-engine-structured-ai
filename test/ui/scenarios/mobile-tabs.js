"use strict";

/*
| ui.test.js: the phone tab bar (web/public/app/mobile-tabs.js)
|
| Terminal · Files · Chat · Projects · More, under 640px only. Terminal,
| Files and Projects are pages (their dialogs marked as-page), More opens
| the header menu as a sheet with the project bar's controls, and its
| badge counts waiting approvals (or shows a dot for new log errors). The
| composer's Options opens a bottom sheet (options-sheet.js).
*/

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const harness = require("../harness");

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const byId = id => document.getElementById(id);


const { waitFor } = require("../../helpers/wait-for");


module.exports = async function mobileTabsCases({ test, backdrops, console_ }) {

    const header = () => byId("consoleHeader");
    const tab = name => document.querySelector(`#mobileTabs [data-tab="${name}"]`);
    const closeAll = () => {
        for (let i = 0; i < 10 && globalThis.Modal.openCount > 0; i++) globalThis.Modal.closeTop("test");
    };

    const current = () => [...byId("mobileTabs").querySelectorAll("[aria-current=page]")].map(item => item.dataset.tab);
    const pages = () => backdrops().filter(item => item.classList.contains("as-page"));

    await test("the tab bar is Terminal, Files, Chat, Projects, More, Chat in the middle, and only phones see it", async () => {

        const tabs = [...byId("mobileTabs").querySelectorAll("[data-tab]")];
        assert.deepEqual(tabs.map(item => item.textContent.trim()), ["Terminal", "Files", "Chat", "Projects", "More"]);
        assert.equal(byId("tabChat").getAttribute("aria-current"), "page");
        assert.equal(byId("tabMore").getAttribute("aria-controls"), "consoleMenu");

        const html = fs.readFileSync(path.join(harness.PUBLIC_DIR, "index.html"), "utf8");
        assert.match(html, /href="\/styles\/mobile-tabs\.css"/);

        /* every rule that shows the bar or moves the menu is inside the phone query */
        const css = fs.readFileSync(path.join(harness.PUBLIC_DIR, "styles", "mobile-tabs.css"), "utf8");
        const [outside, inside = ""] = css.split("@media (max-width: 639.98px)");
        assert.match(outside, /\.mobile-tabs,\s*\.mobile-sheet-project \{ display: none; \}/);
        assert.doesNotMatch(outside.replace(/\/\*[\s\S]*?\*\//g, ""), /\.project-bar|\.meta|\.mobile-menu-toggle/);
        assert.match(inside, /\.project-bar \{ display: none; \}/);
        assert.match(inside, /\.mobile-menu-toggle \{ display: none; \}/);
    });

    await test("Terminal, Files and Projects open as pages that take the conversation's place; Chat goes back", async () => {

        for (const name of ["terminal", "files", "projects"]) {
            closeAll();
            tab(name).dispatch("click");
            await sleep(20);
            assert.deepEqual(pages().map(item => item.dataset.page), [name], `${name} is a page`);
            assert.ok(document.body.classList.contains("page-open"), "the conversation makes room (CSS, phones only)");
            assert.deepEqual(current(), [name], `the ${name} tab is the current one`);

            tab("chat").dispatch("click");
            await sleep(10);
            assert.equal(backdrops().length, 0, `Chat closed the ${name} page`);
            assert.equal(document.body.classList.contains("page-open"), false);
            assert.deepEqual(current(), ["chat"]);
        }

        /* every rule that turns a dialog into a page is inside the phone query */
        const css = fs.readFileSync(path.join(harness.PUBLIC_DIR, "styles", "mobile-tabs.css"), "utf8");
        const [outside, inside = ""] = css.split("@media (max-width: 639.98px)");
        assert.doesNotMatch(outside.replace(/\/\*[\s\S]*?\*\//g, ""), /as-page|page-open|#discussionButton/);
        assert.match(inside, /\.modal-backdrop\.as-page \{[^}]*position: static;/);
        assert.match(inside, /body\.page-open > #consoleMain/);
        assert.match(inside, /\.bar-nav #terminalButton,\s*\.bar-nav #filesButton \{ display: none; \}/, "History stays in the More menu");
    });

    await test("switching tabs swaps pages; a dialog over a page closes and the page stays; a page opened over a page covers it", async () => {

        closeAll();
        tab("files").dispatch("click");
        await sleep(20);
        tab("terminal").dispatch("click");
        await sleep(20);
        assert.deepEqual(pages().map(item => item.dataset.page), ["terminal"], "one page at a time");

        const over = globalThis.Modal.open({ title: "Over the page", body: "x" });
        assert.equal(over.isOpen(), true);
        tab("terminal").dispatch("click");
        await sleep(10);
        assert.equal(over.isOpen(), false, "the dialog opened over the page closed");
        assert.deepEqual(pages().map(item => item.dataset.page), ["terminal"], "the page itself stayed");

        /* the menu (or the palette) opens Files while Terminal is shown */
        byId("filesButton").dispatch("click");
        await sleep(20);
        assert.deepEqual(pages().map(item => [item.dataset.page, item.classList.contains("page-behind")]), [["terminal", true], ["files", false]]);
        assert.deepEqual(current(), ["files"]);
        globalThis.Modal.closeTop("test");
        await sleep(10);
        assert.deepEqual(pages().map(item => [item.dataset.page, item.classList.contains("page-behind")]), [["terminal", false]]);
        assert.deepEqual(current(), ["terminal"], "back on the page under it");

        tab("chat").dispatch("click");
        await sleep(10);

        /* the project dashboard is a page too: Projects is current while it shows */
        const dashboard = byId("projectDashboard");
        dashboard.hidden = false;
        await sleep(5);
        assert.deepEqual(current(), ["projects"]);
        dashboard.hidden = true;
        await sleep(5);
        assert.deepEqual(current(), ["chat"]);
    });

    await test("More opens the menu as a sheet with the project's controls, and closes again", async () => {

        closeAll();
        tab("more").dispatch("click");
        await sleep(5);

        assert.ok(header().classList.contains("menu-open"), "the header menu is open");
        assert.equal(byId("tabMore").getAttribute("aria-expanded"), "true");
        assert.equal(byId("tabChat").getAttribute("aria-current"), null);
        assert.equal(byId("mobileSheetProjectName").textContent, byId("activeProjectName").textContent.trim());

        /* the document's click-outside handler does not undo the tab's own click */
        assert.ok(header().classList.contains("menu-open"));

        tab("more").dispatch("click");
        await sleep(5);
        assert.equal(header().classList.contains("menu-open"), false, "More toggles the sheet");
        assert.equal(byId("tabMore").getAttribute("aria-expanded"), "false");
        assert.equal(byId("tabChat").getAttribute("aria-current"), "page");

        /* choosing an item closes the sheet (the menu's own handler) */
        tab("more").dispatch("click");
        await sleep(5);
        byId("skillsButton").dispatch("click");
        await sleep(5);
        assert.equal(header().classList.contains("menu-open"), false);
        assert.equal(byId("tabMore").getAttribute("aria-expanded"), "false");
        closeAll();

        /* a click elsewhere closes it too */
        tab("more").dispatch("click");
        await sleep(5);
        byId("chat").dispatch("click");
        await sleep(5);
        assert.equal(header().classList.contains("menu-open"), false);
    });

    await test("the sheet's New conversation and New project act like the project bar's buttons", async () => {

        const clicked = [];
        const spy = id => {
            const listener = () => clicked.push(id);
            byId(id).addEventListener("click", listener);
            return () => byId(id).removeEventListener("click", listener);
        };
        const undo = [spy("clearButton"), spy("newProjectButton")];

        try {
            tab("more").dispatch("click");
            byId("sheetNewProject").dispatch("click");
            await sleep(10);
            assert.deepEqual(clicked, ["newProjectButton"]);
            assert.equal(header().classList.contains("menu-open"), false);
            closeAll();

            byId("sheetNewConversation").dispatch("click");
            await sleep(10);
            assert.deepEqual(clicked, ["newProjectButton", "clearButton"]);
        } finally {
            undo.forEach(fn => fn());
            closeAll();
        }
    });

    await test("Options opens a bottom sheet: this task's controls, quick settings and the full dialogs; Discussion is in the menu", async () => {

        closeAll();
        const toggle = byId("composerOptionsToggle");
        const runOptions = byId("runOptions");
        const home = byId("composerAdvanced");
        assert.equal(runOptions.parentElement, home);

        const quick = { settings: [
            { key: "AGENT_PROVIDER", group: "endpoint", type: "enum", values: ["openai-compatible", "anthropic"], value: "openai-compatible", source: "default", description: "Which provider API to speak." },
            { key: "ENDPOINT_MAIN_MODEL", group: "endpoint.main", type: "string", value: "main-model", source: "default", description: "Main model." },
            { key: "MAX_ITERATIONS", group: "budget", type: "number", value: 50, source: "default", description: "Iterations before the run stops." },
            { key: "MAX_PARALLEL_TOOLS", group: "budget", type: "number", value: 4, source: "default", description: "Not a quick setting." }
        ] };
        const roles = [
            { role: "MAIN", model: "main-model", model_ref: "main-model", model_source: "layer", provider: "openai-compatible" },
            { role: "L1", model: "main-model", model_ref: "main-model", model_source: "inherited:MAIN", provider: "openai-compatible" }
        ];
        const catalog = { models: ["main-model"], byRole: { MAIN: ["main-model", "big-model"] }, errors: {}, roles };
        /* earlier scenarios script these routes: this test answers them itself */
        const realFetch = global.fetch;
        global.fetch = async (url, options = {}) => {
            const route = String(url).split("?")[0];
            const method = String(options.method || "GET").toUpperCase();
            if (method === "GET" && (route === "/api/settings" || route === "/api/models" || route === "/api/models/effective")) {
                const body = route === "/api/settings" ? quick : route === "/api/models" ? catalog : { roles };
                return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
            }
            return realFetch(url, options);
        };

        try {
            toggle.dispatch("click");
            await sleep(30);
            const sheet = () => document.querySelector(".modal.options-sheet");
            assert.ok(sheet(), "the sheet is open");
            assert.equal(toggle.getAttribute("aria-expanded"), "true");
            assert.ok(sheet().contains(runOptions), "effort, cap and raw moved into the sheet");
            assert.ok(sheet().contains(byId("taskEffort")), "the same controls, so their values carry over");
            assert.equal(sheet().querySelector(".options-sheet-discussion"), null, "Discussion is not in the sheet");
            assert.ok(byId("discussionButton").closest("#consoleMenu .bar-nav"), "Discussion is in the More menu");

            await waitFor(() => sheet().querySelector('.quick-settings .effective-model[data-role="MAIN"]'), { label: "the models in effect" });
            const labels = [...sheet().querySelectorAll(".quick-settings .setting .label")].map(item => item.textContent);
            assert.equal(labels[0], "Auto-continue");
            assert.deepEqual(labels, ["Auto-continue", "Models in effect", "Max iterations"], `only the quick ones, in order, no Provider: ${labels.join(", ")}`);
            const modelTrigger = sheet().querySelector('.quick-settings .effective-model[data-role="MAIN"] .model-picker-trigger');
            assert.equal(modelTrigger.textContent.trim(), "main-model", "the main model shows the current model");
            const inherited = sheet().querySelector('.quick-settings .effective-model[data-role="L1"]');
            assert.match(inherited.textContent, /main-model \(inherited\)/, "an empty layer shows what it inherits");
            assert.match(inherited.textContent, /inherited from Main/);
            modelTrigger.dispatch("click");
            await sleep(0);
            const picker = document.querySelector(".modal.model-picker-modal");
            const models = [...picker.querySelectorAll(".model-option")].map(option => option.textContent.trim());
            assert.equal(models[0], "main-model", "the picker lists the catalog, current model first");
            assert.equal(picker.querySelector('.model-option[aria-selected="true"]').textContent.trim(), "main-model");
            globalThis.Modal.closeTop("test");
            assert.ok(sheet(), "closing the picker leaves the Options sheet open");
            assert.ok(!labels.some(label => /_/.test(label)), "friendly names, not keys");
            assert.equal(sheet().querySelector(".quick-settings .group-card"), null, "the quick rows are part of the sheet, not a card in it");

            const iterations = sheet().querySelector('.quick-settings [data-key="MAX_ITERATIONS"] input');
            iterations.value = "40";
            iterations.dispatchEvent(new window.Event("change", { bubbles: true }));
            await sleep(10);
            assert.ok(console_.posted.some(item => item.url === "/api/settings" && item.body?.key === "MAX_ITERATIONS" && String(item.body.value) === "40"), "saved like the Settings dialog saves");

            globalThis.Modal.closeTop("test");
            await sleep(10);
            assert.equal(sheet(), null, "the sheet closed");
            assert.equal(runOptions.parentElement, home, "the controls went back under the composer");
            assert.equal(toggle.getAttribute("aria-expanded"), "false");
            closeAll();

            toggle.dispatch("click");
            await sleep(10);
            [...sheet().querySelectorAll(".modal-foot button")].find(button => button.textContent === "LLM settings").dispatch("click");
            await sleep(10);
            assert.equal(sheet(), null);
            assert.ok(document.querySelector(".modal.settings-modal"), "LLM settings opened in its place");
            closeAll();

        } finally {
            global.fetch = realFetch;
        }

        assert.equal(document.querySelector(".composer #discussionButton"), null, "Discussion is not under the composer");
    });

    await test("plan S7: tapping Chat, Terminal or Files never closes an approval; a new one reopens it", async () => {

        closeAll();
        tab("chat").dispatch("click");
        await sleep(10);

        const approvalOpen = () => backdrops().some(item => item.querySelector(".approval-modal"));
        const ask = id => console_.send({ type: "approval:request", id, agent: "main_agent", tool: "fs_write", reason: "r", groups: [], arguments: { path: `${id}.md` } });

        ask("mobile_a");
        await sleep(5);
        assert.ok(approvalOpen());

        for (const name of ["chat", "terminal", "files", "chat"]) {
            tab(name).dispatch("click");
            await sleep(15);
            assert.ok(approvalOpen(), `tapping ${name} closed the approval`);
        }

        /* dismissed by the operator, a new request opens it again */
        backdrops().find(item => item.querySelector(".approval-modal")).querySelector(".modal-close").dispatch("click");
        await sleep(5);
        assert.equal(approvalOpen(), false);
        ask("mobile_b");
        await sleep(5);
        assert.ok(approvalOpen(), "a new approval reopens the dialog");

        for (const id of ["mobile_a", "mobile_b"]) console_.send({ type: "approval:resolved", id, approved: false });
        await sleep(5);
        assert.equal(approvalOpen(), false);
        closeAll();
    });

    /* plan U2: an editor with unsaved text asks before a tab or Escape closes it */
    await test("plan U2: with unsaved edits, a tab switch or Escape asks Discard? first", async () => {

        closeAll();
        const editorOpen = () => Boolean(document.querySelector(".modal.file-editor-modal"));
        const confirm = () => document.querySelector(".modal.confirm-modal");
        const choose = label => [...confirm().querySelectorAll(".modal-foot button")].find(button => button.textContent === label).dispatch("click");

        byId("filesButton").dispatch("click");
        await sleep(20);
        const files = document.querySelector(".modal.files-modal");
        [...files.querySelectorAll(".file-entry-open")].find(button => button.querySelector(".file-name").textContent === "README.md").dispatch("click");
        await sleep(20);
        const editorModal = document.querySelector(".modal.file-editor-modal");
        [...editorModal.querySelectorAll('.files-mode [role="radio"]')].find(button => button.textContent === "Edit").dispatch("click");
        await sleep(10);
        const area = editorModal.querySelector(".files-textarea");
        area.value = "unsaved draft\n";
        area.dispatch("input");

        tab("chat").dispatch("click");
        await sleep(15);
        assert.ok(editorOpen(), "the tab did not close the dirty editor");
        assert.match(confirm().textContent, /Discard the unsaved changes to README\.md\?/);
        choose("Cancel");
        await sleep(15);
        assert.ok(editorOpen());
        assert.equal(editorModal.querySelector(".files-textarea").value, "unsaved draft\n", "the draft is kept");

        document.dispatch("keydown", { key: "Escape" });
        await sleep(15);
        assert.ok(editorOpen() && confirm(), "Escape asks too");
        choose("Discard");
        await sleep(15);
        assert.equal(editorOpen(), false, "discarded: the editor closes");
        closeAll();
    });

    await test("More counts waiting approvals, or shows a dot for new log errors", async () => {

        const badge = byId("tabMoreBadge");
        const approvals = byId("approvalsButton");
        const logs = byId("logsBadge");
        const before = { approvals: approvals.hidden, count: byId("approvalsCount").textContent, logs: logs.hidden };

        try {
            approvals.hidden = true;
            logs.hidden = true;
            await sleep(5);
            assert.equal(badge.hidden, true);

            logs.hidden = false;
            await sleep(5);
            assert.equal(badge.hidden, false);
            assert.ok(badge.classList.contains("dot"));
            assert.equal(byId("tabMore").getAttribute("aria-label"), "More, new log errors");

            byId("approvalsCount").textContent = "2";
            approvals.hidden = false;
            await sleep(5);
            assert.equal(badge.textContent, "2");
            assert.equal(badge.classList.contains("dot"), false);
            assert.equal(byId("tabMore").getAttribute("aria-label"), "More, 2 approvals waiting");
        } finally {
            approvals.hidden = before.approvals;
            byId("approvalsCount").textContent = before.count;
            logs.hidden = before.logs;
            await sleep(5);
        }
    });
};
