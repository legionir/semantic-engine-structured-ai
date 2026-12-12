"use strict";

/*
|--------------------------------------------------------------------------
| Shared UI components (UI-0.4)
|--------------------------------------------------------------------------
|
| The component library in web/public/ui is what every later phase builds
| on. These tests run the real modules in a happy-dom window: the sheet
| must answer the Android Back button and hand focus back to its trigger,
| the toast must carry Undo, and the small primitives must stay dumb.
|--------------------------------------------------------------------------
*/

const path = require("path");
const assert = require("assert");
const { pathToFileURL } = require("url");
const { waitFor } = require("../helpers/wait-for");
const harness = require("./harness");

const browser = harness.createWindow();
harness.installGlobals(browser);

const ui = name =>
    import(pathToFileURL(path.join(harness.PUBLIC_DIR, "ui", name)).href);

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

const results = [];

async function test(name, fn) {
    try {
        await fn();
        results.push({ name, ok: true });
        console.log(`  ok   ${name}`);
    } catch (error) {
        results.push({ name, ok: false, error });
        console.log(`  FAIL ${name}`);
        console.log(`       ${error.message}`);
        if (process.env.UI_TRACE) console.log(error.stack);
    }
}

async function main() {

    console.log("shared ui components");

    const { createSheet, isSheetPopState } = await ui("sheet.js");
    const { showToast } = await ui("toast.js");
    const { icon, ICON_NAMES } = await ui("icon.js");
    const { pressable } = await ui("pressable.js");
    const { listRow } = await ui("list-row.js");
    const { vibrate, HAPTIC } = await ui("haptics.js");
    const { withViewTransition } = await ui("motion.js");

    await test("sheet closes on Android Back (popstate) and returns focus to the trigger", async () => {

        const trigger = document.createElement("button");
        trigger.textContent = "Open";
        document.body.append(trigger);

        const content = document.createElement("button");
        content.textContent = "Inside";

        const sheet = createSheet({ title: "Pick", content, trigger });

        sheet.open();
        assert.ok(sheet.isOpen, "sheet should be open");
        assert.ok(
            document.querySelector(".s-sheet-backdrop"),
            "backdrop should be in the document"
        );
        assert.notStrictEqual(
            document.activeElement,
            trigger,
            "focus should move into the sheet"
        );

        window.dispatch("popstate");
        await waitFor(() => !sheet.isOpen, { label: "the sheet closing on Back" });

        assert.ok(!sheet.isOpen, "Back should close the sheet");
        assert.strictEqual(
            document.querySelector(".s-sheet-backdrop"),
            null,
            "backdrop should be removed"
        );
        assert.strictEqual(
            document.activeElement,
            trigger,
            "focus should return to the trigger"
        );

        trigger.remove();
    });

    await test("sheet closes on Escape", async () => {

        const sheet = createSheet({ title: "Pick", content: document.createElement("div") });

        sheet.open();
        document.dispatch("keydown", { key: "Escape" });
        await waitFor(() => !sheet.isOpen, { label: "the sheet closing on Escape" });

        assert.ok(!sheet.isOpen, "Escape should close the sheet");
    });

    await test("sheet dismisses when dragged down past the snap threshold", async () => {

        const sheet = createSheet({ title: "Pick", content: document.createElement("div") });

        sheet.open();

        const handle = document.querySelector(".s-sheet-handle");
        handle.dispatch("pointerdown", { clientY: 100 });
        handle.dispatch("pointermove", { clientY: 220 });
        handle.dispatch("pointerup", { clientY: 220 });
        await waitFor(() => !sheet.isOpen, { label: "the sheet dismissing on drag" });

        assert.ok(!sheet.isOpen, "a decisive downward drag should dismiss the sheet");
    });

    await test("sheet snaps back on a short drag", async () => {

        const sheet = createSheet({ title: "Pick", content: document.createElement("div") });

        sheet.open();

        const handle = document.querySelector(".s-sheet-handle");
        handle.dispatch("pointerdown", { clientY: 100 });
        handle.dispatch("pointermove", { clientY: 130 });
        handle.dispatch("pointerup", { clientY: 130 });

        assert.ok(sheet.isOpen, "a short drag should snap back, not close");
        sheet.close();
    });

    await test("toast action (Undo) fires the callback and removes the toast", async () => {

        let undone = false;

        const toast = showToast({
            message: "Widget removed",
            actionLabel: "Undo",
            onAction: () => { undone = true; },
            duration: 0
        });

        const action = toast.el.querySelector(".s-toast-action");
        assert.ok(action, "undo action should be rendered");

        action.dispatch("click");

        assert.ok(undone, "Undo should call onAction");
        assert.ok(!toast.el.isConnected, "toast should be gone after Undo");
    });

    await test("toast auto-dismisses after its duration", async () => {

        const toast = showToast({ message: "Saved", duration: 15 });

        assert.ok(toast.el.isConnected, "toast should be visible first");

        await sleep(40);

        assert.ok(!toast.el.isConnected, "toast should dismiss itself");
    });

    await test("icon renders an inline accessible svg", () => {

        const home = icon("home", { label: "Home" });

        assert.strictEqual(home.tagName, "svg");
        assert.strictEqual(home.getAttribute("role"), "img");
        assert.ok(home.querySelector("title"), "labelled icon should carry a title");

        const bare = icon("plus");
        assert.strictEqual(bare.getAttribute("aria-hidden"), "true");

        assert.ok(ICON_NAMES.includes("chat"), "the tab bar needs a chat glyph");
    });

    await test("haptics reaches navigator.vibrate and stays silent without it", () => {

        const calls = [];

        Object.defineProperty(navigator, "vibrate", {
            configurable: true,
            writable: true,
            value: pattern => calls.push(pattern)
        });

        vibrate(HAPTIC.success);
        assert.deepStrictEqual(calls, [HAPTIC.success]);

        delete navigator.vibrate;
        vibrate(HAPTIC.tap);
        assert.strictEqual(calls.length, 1, "a missing vibrate must not throw");
    });

    await test("pressable toggles the pressed state", () => {

        const el = pressable(document.createElement("div"));

        el.dispatch("pointerdown");
        assert.ok(el.classList.contains("is-pressed"), "pressed on pointerdown");

        el.dispatch("pointerup");
        assert.ok(!el.classList.contains("is-pressed"), "released on pointerup");
    });

    await test("list rows: clickable rows are buttons, passive rows are divs", () => {

        let clicked = false;

        const row = listRow({
            title: "my-project",
            subtitle: "main · 2 approvals",
            onClick: () => { clicked = true; }
        });

        assert.strictEqual(row.tagName, "BUTTON");
        row.dispatch("click");
        assert.ok(clicked, "click should reach the handler");
        assert.strictEqual(
            row.querySelector(".s-row-title").textContent,
            "my-project"
        );

        const passive = listRow({ title: "info only" });
        assert.strictEqual(passive.tagName, "DIV");
    });

    await test("motion falls back to a plain update with a finished promise", async () => {

        let updated = false;

        const result = withViewTransition(() => { updated = true; });

        await result.finished;
        assert.ok(updated, "the update should run without View Transitions");
    });

    await test("a confirm opened from a sheet sits above it; Escape closes the confirm first (review #3/#4)", async () => {

        const fs = require("fs");
        const css = name => fs.readFileSync(path.join(harness.PUBLIC_DIR, "styles", name), "utf8");
        const token = name => Number(css("tokens.css").match(new RegExp(`${name}:\\s*(\\d+)`))[1]);
        assert.ok(token("--z-modal") > token("--z-sheet"), "the modal layer is above the sheet layer");
        assert.match(css("ui/sheet.css"), /z-index:\s*var\(--z-sheet/, "the sheet uses the sheet layer");
        assert.match(css("execution.css"), /\.modal-backdrop\s*\{[^}]*z-index:\s*var\(--z-modal/, "the modal uses the modal layer");

        const Modal = require(path.join(harness.PUBLIC_DIR, "modal.js"));
        let sheetClosed = 0;
        const sheet = createSheet({ title: "Agents", content: document.createElement("div"), onClose: () => { sheetClosed += 1; } });
        sheet.open();

        Modal.open({ title: "Delete agent?", body: "Sure?" });
        assert.strictEqual(Modal.openCount, 1, "the confirm is open");

        document.dispatch("keydown", { key: "Escape" });
        await waitFor(() => Modal.openCount === 0, { label: "Escape closing the confirm on top" });
        assert.ok(sheet.isOpen, "the sheet under it stays open");

        document.dispatch("keydown", { key: "Escape" });
        await waitFor(() => !sheet.isOpen, { label: "the sheet closing on the second Escape" });
        await waitFor(() => sheetClosed >= 1, { label: "onClose after the sheet closed" });
        /* both cleanup paths (animation end and the fallback timer) have had their turn */
        for (let tick = 0; tick < 4; tick++) await sleep(100);
        assert.strictEqual(sheetClosed, 1, "onClose runs exactly once (review #6)");
    });

    await test("a later sheet takes the modal layer, and Back only dismisses the top sheet", async () => {

        const fs = require("fs");
        const css = fs.readFileSync(path.join(harness.PUBLIC_DIR, "styles/ui/sheet.css"), "utf8");
        assert.match(css, /\.modal-backdrop:not\(\.as-page\) ~ \.s-sheet-backdrop\s*\{[^}]*z-index:\s*var\(--z-modal/);

        const parent = createSheet({ title: "Options" });
        const child = createSheet({ title: "Model picker" });
        parent.open();
        child.open();
        try {
            window.dispatchEvent(new window.PopStateEvent("popstate"));
            await waitFor(() => !child.isOpen, { label: "Back closing the picker" });
            assert.ok(parent.isOpen, "Back does not also dismiss Options");
            window.dispatchEvent(new window.PopStateEvent("popstate"));
            await waitFor(() => !parent.isOpen, { label: "second Back closing Options" });
        } finally {
            await child.close();
            await parent.close();
        }
    });

    await test("closing a sheet through history.back() is not a page navigation (review #5)", async () => {

        let pageHandled = 0;
        const pageHandler = event => { if (!isSheetPopState(event)) pageHandled += 1; };
        window.addEventListener("popstate", pageHandler);

        const realBack = history.back;
        history.back = () => setTimeout(() => window.dispatch("popstate"), 0);

        try {
            const sheet = createSheet({ title: "Menu", content: document.createElement("div") });
            sheet.open();
            sheet.close();
            await waitFor(() => !sheet.isOpen, { label: "the sheet closing" });
            await sleep(30);
            assert.strictEqual(pageHandled, 0, "the sheet's back() does not reach page popstate handlers");

            const other = createSheet({ title: "Menu", content: document.createElement("div") });
            other.open();
            window.dispatch("popstate");
            await waitFor(() => !other.isOpen, { label: "the sheet closing on Back" });
            assert.strictEqual(pageHandled, 0, "Back out of a sheet is not a page navigation either");

            window.dispatch("popstate");
            assert.strictEqual(pageHandled, 1, "a real Back with no sheet open still reaches the page");
        } finally {
            history.back = realBack;
            window.removeEventListener("popstate", pageHandler);
        }
    });

    const failed = results.filter(item => !item.ok);

    console.log(`\n${results.length - failed.length}/${results.length} passed`);

    process.exit(failed.length === 0 ? 0 : 1);
}

main();
