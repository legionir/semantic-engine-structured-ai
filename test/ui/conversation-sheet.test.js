"use strict";

/*
|--------------------------------------------------------------------------
| Shared conversation sheet (F1-5 / C3-9)
|--------------------------------------------------------------------------
|
| web/public/ui/conversation-sheet.js in a happy-dom window: a row swiped
| left leaves the list with an Undo toast and is deleted only when the
| toast expires; Undo puts it back and nothing is deleted; a short swipe
| springs back; a long press (or the context menu, or F2) renames it in
| place, Escape keeps the old name; the Delete key deletes.
|--------------------------------------------------------------------------
*/

const path = require("path");
const assert = require("assert");
const { pathToFileURL } = require("url");
const harness = require("./harness");
const { waitFor } = require("../helpers/wait-for");

const browser = harness.createWindow();
harness.installGlobals(browser);

const ui = name => import(pathToFileURL(path.join(harness.PUBLIC_DIR, "ui", name)).href);
const results = [];

async function test(name, fn) {
    try {
        await fn();
        results.push({ name, ok: true });
        console.log(`  ok   ${name}`);
    } catch (error) {
        results.push({ name, ok: false, error });
        console.log(`  FAIL ${name}\n       ${error.message}`);
    } finally {
        document.body.innerHTML = "";
    }
}

const ROWS = [
    { id: "a", title: "Alpha chat", subtitle: "first", group: "TODAY" },
    { id: "b", title: "Beta chat", subtitle: "second", group: "TODAY" },
    { id: "c", title: "Old chat", subtitle: "third", group: "OLDER" }
];

const rowOf = title => [...document.querySelectorAll(".s-sheet-backdrop .s-row")].find(row => row.textContent.includes(title));
const swipe = (row, dx) => {
    row.dispatch("pointerdown", { clientX: 300, clientY: 20 });
    row.dispatch("pointermove", { clientX: 300 + dx / 2, clientY: 21 });
    row.dispatch("pointermove", { clientX: 300 + dx, clientY: 21 });
    row.dispatch("pointerup", { clientX: 300 + dx, clientY: 21 });
    row.dispatch("click");
};


async function main() {

    console.log("shared conversation sheet");

    const { openConversationList, deleteWithUndo, isDeletePending } = await ui("conversation-sheet.js");

    const open = extra => {
        const calls = { picked: [], deleted: [], renamed: [] };
        openConversationList({
            title: "Conversations",
            rows: ROWS.map(row => ({ ...row })),
            groups: ["TODAY", "OLDER"],
            current: "a",
            onPick: entry => calls.picked.push(entry.id),
            onDelete: (entry, handles) => calls.deleted.push({ id: entry.id, ...handles }),
            onRename: async (entry, title) => calls.renamed.push([entry.id, title]),
            ...extra
        });
        return calls;
    };

    await test("swipe left past the threshold deletes the row; its heading goes with the last row", async () => {
        const calls = open();
        const old = rowOf("Old chat");
        swipe(old, -160);
        assert.deepEqual(calls.deleted.map(call => call.id), ["c"]);
        assert.deepEqual(calls.picked, [], "the swipe's click is not a pick");
        assert.equal(old.closest(".chat-sheet-item").hidden, true);
        const older = [...document.querySelectorAll(".chat-sheet-group")].find(node => node.textContent === "OLDER");
        assert.equal(older.hidden, true, "an empty group hides its heading");

        calls.deleted[0].restore();
        assert.equal(old.closest(".chat-sheet-item").hidden, false, "restore puts it back");
        assert.equal(older.hidden, false);
    });

    await test("a short swipe springs back; a tap picks", async () => {
        const calls = open();
        const beta = rowOf("Beta chat");
        swipe(beta, -30);
        assert.deepEqual(calls.deleted, []);
        assert.equal(beta.style.transform, "");
        beta.dispatch("click");
        await waitFor(() => calls.picked.length === 1, { label: "the pick after the sheet closes" });
        assert.deepEqual(calls.picked, ["b"]);
    });

    await test("long press renames in place: Enter saves, Escape keeps the old name", async () => {
        const calls = open({ longPressMs: 20 });
        const alpha = rowOf("Alpha chat");
        alpha.dispatch("pointerdown", { clientX: 10, clientY: 10 });
        await waitFor(() => document.querySelector(".chat-sheet-rename-input"), { label: "the rename field" });
        const input = document.querySelector(".chat-sheet-rename-input");
        alpha.dispatch("pointerup", { clientX: 10, clientY: 10 });
        alpha.dispatch("click");
        assert.equal(input.value, "Alpha chat");
        assert.equal(alpha.hidden, true);
        input.value = "  Renamed   chat ";
        input.closest("form").dispatch("submit");
        await waitFor(() => calls.renamed.length === 1, { label: "the rename" });
        assert.deepEqual(calls.renamed, [["a", "Renamed chat"]]);
        assert.equal(alpha.querySelector(".s-row-title").textContent, "Renamed chat");
        assert.deepEqual(calls.picked, [], "the long press's click is not a pick");

        const beta = rowOf("Beta chat");
        beta.dispatch("contextmenu");
        const field = document.querySelector(".chat-sheet-rename-input");
        field.value = "Nope";
        field.dispatch("keydown", { key: "Escape" });
        assert.ok(document.querySelector(".s-sheet-backdrop"), "Escape in the field does not close the sheet");
        assert.equal(beta.querySelector(".s-row-title").textContent, "Beta chat");
        assert.equal(calls.renamed.length, 1);
    });

    await test("a failed rename puts the old name back", async () => {
        open({ onRename: async () => { throw new Error("offline"); } });
        const beta = rowOf("Beta chat");
        beta.dispatch("keydown", { key: "F2" });
        const field = document.querySelector(".chat-sheet-rename-input");
        field.value = "New name";
        field.closest("form").dispatch("submit");
        await waitFor(() => beta.querySelector(".s-row-title").textContent === "Beta chat", { label: "the old name back" });
    });

    await test("the Delete key deletes the focused row", async () => {
        const calls = open();
        rowOf("Beta chat").dispatch("keydown", { key: "Delete" });
        assert.deepEqual(calls.deleted.map(call => call.id), ["b"]);
    });

    await test("deleteWithUndo: commit after the toast; Undo restores and nothing is deleted", async () => {
        const done = [];
        deleteWithUndo({ id: "x", message: "Deleted", duration: 30, commit: () => done.push("x") });
        assert.equal(isDeletePending("x"), true);
        await waitFor(() => done.length === 1, { label: "the commit" });
        assert.equal(isDeletePending("x"), false);

        const restored = [];
        deleteWithUndo({ id: "y", message: "Deleted", duration: 60, commit: () => done.push("y"), restore: () => restored.push("y") });
        const undo = [...document.querySelectorAll(".s-toast-action")].pop();
        assert.equal(undo.textContent, "Undo");
        undo.dispatch("click");
        assert.deepEqual(restored, ["y"]);
        await new Promise(resolve => setTimeout(resolve, 100));
        assert.deepEqual(done, ["x"], "an undone delete never runs");
    });

    await test("a row whose delete waits on Undo stays out of a sheet opened meanwhile", async () => {
        deleteWithUndo({ id: "c", message: "Deleted", duration: 60, commit: () => {} });
        open();
        assert.equal(rowOf("Old chat"), undefined);
        await waitFor(() => !isDeletePending("c"), { label: "the commit" });
    });

    const failed = results.filter(item => !item.ok);
    console.log(`\n${results.length - failed.length}/${results.length} passed`);
    process.exit(failed.length === 0 ? 0 : 1);
}

main();
