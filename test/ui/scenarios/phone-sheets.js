"use strict";

/*
| ui.test.js: dialogs as the shared sheet on phones (UI-2.1, S2-3)
|
| Under 640px the More tab shows the header menu in the shared bottom sheet
| (more-sheet.js) with a search field that filters its entries, and the
| dialogs opened through dialog.js are sheets too: role=dialog named by
| their title, Escape closes them and reports it, a choice closes them with
| its reason. From 640px up the same calls are Modal dialogs, unchanged.
*/

const assert = require("assert");
const path = require("path");
const { pathToFileURL } = require("url");
const harness = require("../harness");
const { waitFor } = require("../../helpers/wait-for");

const byId = id => document.getElementById(id);
const app = name => import(pathToFileURL(path.join(harness.PUBLIC_DIR, "app", name)).href);


module.exports = async function phoneSheetsCases({ test }) {

    const original = window.matchMedia;
    const narrow = query => ({ matches: /max-width/.test(query), media: query, addEventListener() {}, removeEventListener() {} });
    const phone = () => { window.matchMedia = narrow; globalThis.matchMedia = narrow; };
    const desktop = () => { window.matchMedia = original; globalThis.matchMedia = original; };

    const tab = name => document.querySelector(`#mobileTabs [data-tab="${name}"]`);
    const header = () => byId("consoleHeader");
    const moreSheet = () => document.querySelector(".s-sheet-backdrop .s-sheet.more-sheet");
    const escape = () => document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    const shown = () => [...byId("consoleMenu").querySelectorAll(".bar-nav > button")]
        .filter(item => !item.classList.contains("more-filtered")).map(item => item.id);

    await test("More on a phone is the shared sheet: the menu moves in, Escape puts it back", async () => {

        phone();
        try {
            tab("more").dispatch("click");
            await waitFor(() => moreSheet(), { label: "the More sheet" });

            const panel = moreSheet();
            assert.equal(panel.getAttribute("role"), "dialog");
            assert.equal(panel.getAttribute("aria-modal"), "true");
            assert.equal(panel.getAttribute("aria-label"), "More");
            assert.ok(panel.contains(byId("consoleMenu")), "the header menu is drawn in the sheet");
            assert.ok(header().classList.contains("menu-open"));
            assert.equal(byId("tabMore").getAttribute("aria-expanded"), "true");
            assert.equal(document.activeElement, panel, "focus starts on the sheet, not in the search field");

            escape();
            await waitFor(() => !moreSheet(), { label: "the sheet closing" });
            assert.equal(byId("consoleMenu").parentElement, header(), "the menu is back in the header");
            assert.equal(header().classList.contains("menu-open"), false);
            assert.equal(byId("tabMore").getAttribute("aria-expanded"), "false");

            /* the tab toggles it, as before */
            tab("more").dispatch("click");
            await waitFor(() => moreSheet(), { label: "the More sheet again" });
            tab("more").dispatch("click");
            await waitFor(() => !moreSheet(), { label: "More closing it" });
            assert.equal(byId("consoleMenu").parentElement, header());
        } finally {
            desktop();
        }
    });

    await test("the More sheet's search filters its entries; Enter opens the first; nothing found says so", async () => {

        phone();
        const clicked = [];
        const spy = () => clicked.push("schedules");
        byId("schedulesButton").addEventListener("click", spy);
        try {
            tab("more").dispatch("click");
            await waitFor(() => moreSheet(), { label: "the More sheet" });

            const field = moreSheet().querySelector("input.more-sheet-search");
            assert.ok(field, "the sheet has a search field");
            assert.equal(field.type, "search");
            assert.equal(field.getAttribute("aria-label"), "Search More");

            field.value = "sched";
            field.dispatch("input");
            assert.deepEqual(shown(), ["schedulesButton"], "only the matching entry is left");
            const separators = [...byId("consoleMenu").querySelectorAll(".bar-nav-sep")];
            const visible = separators.filter(item => !item.classList.contains("more-filtered")).map(item => item.dataset.label);
            assert.deepEqual(visible, ["Work"], "only its group's heading stays");
            assert.ok(byId("mobileSheetProject").classList.contains("more-filtered"), "the project block steps aside while searching");

            field.value = "zzzz";
            field.dispatch("input");
            assert.deepEqual(shown(), []);
            assert.equal(moreSheet().querySelector(".more-sheet-empty").hidden, false, "No matches shows");

            field.value = "sched";
            field.dispatch("input");
            field.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
            assert.deepEqual(clicked, ["schedules"], "Enter opens the first match");
            await waitFor(() => !moreSheet(), { label: "the choice closing the sheet" });
            assert.equal(byId("consoleMenu").querySelectorAll(".more-filtered").length, 0, "the filter is cleared");
        } finally {
            byId("schedulesButton").removeEventListener("click", spy);
            for (let i = 0; i < 10 && globalThis.Modal.openCount > 0; i++) globalThis.Modal.closeTop("test");
            desktop();
        }
    });

    await test("a confirmation on a phone is a sheet named by its title; a choice or Escape closes it", async () => {

        const { confirmDialog } = await app("operator-api.js");
        const sheet = () => document.querySelector(".s-sheet.dialog-sheet.confirm-modal");

        phone();
        try {
            const answer = confirmDialog("Delete it?", { title: "Delete file", confirmLabel: "Delete" });
            await waitFor(() => sheet(), { label: "the confirmation sheet" });
            assert.equal(document.querySelector(".modal.confirm-modal"), null, "not a Modal on a phone");
            const heading = byId(sheet().getAttribute("aria-labelledby"));
            assert.equal(heading.textContent, "Delete file");
            assert.equal(sheet().getAttribute("aria-modal"), "true");
            [...sheet().querySelectorAll("button")].find(button => button.textContent === "Delete").dispatch("click");
            assert.equal(await answer, true);
            await waitFor(() => !sheet(), { label: "the sheet closing" });

            const dismissed = confirmDialog("Again?");
            await waitFor(() => sheet(), { label: "the second sheet" });
            escape();
            assert.equal(await dismissed, false, "Escape is a no");
            await waitFor(() => !sheet(), { label: "Escape closing it" });
        } finally {
            desktop();
        }

        /* a desktop keeps the Modal */
        const later = confirmDialog("Desktop?");
        assert.ok(document.querySelector(".modal.confirm-modal"), "a Modal from 640px up");
        globalThis.Modal.closeTop("test");
        assert.equal(await later, false);
    });

    await test("a dialog that asks before closing, or cannot be dismissed, stays a Modal on a phone", async () => {

        const { openDialog, openDialogCount } = await app("dialog.js");

        phone();
        try {
            const asks = openDialog({ title: "Unsaved", body: "text", beforeClose: () => true });
            assert.ok(asks.element.classList.contains("modal"));
            asks.close("test");
            const blocking = openDialog({ title: "Decide", body: "text", dismissible: false });
            assert.ok(blocking.element.classList.contains("modal"));
            blocking.close("test");

            const reasons = [];
            const plain = openDialog({ title: "Plain", body: "text", onClose: reason => reasons.push(reason) });
            assert.equal(openDialogCount(), 1);
            await waitFor(() => plain.element.closest(".s-sheet"), { label: "the sheet" });
            plain.setTitle("Renamed");
            assert.equal(byId(plain.element.closest(".s-sheet").getAttribute("aria-labelledby")).textContent, "Renamed");
            plain.close("done");
            assert.deepEqual(reasons, ["done"], "close() reports its reason once");
            assert.equal(plain.isOpen(), false);
            await waitFor(() => !document.querySelector(".s-sheet.dialog-sheet"), { label: "the sheet gone" });
        } finally {
            desktop();
        }
    });
};
