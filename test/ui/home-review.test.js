"use strict";

/*
|--------------------------------------------------------------------------
| Home page: frontend review follow-ups (review #13-#16, #21-#25, sheet)
|--------------------------------------------------------------------------
|
| A second happy-dom boot of the home page (its own process, so its own
| module state) for what home.test.js does not pin:
|
|   - Quick chat switches tab in place instead of reloading the page
|   - a sheet's close() resolves only after its Back popstate, and a row
|     acts only after that (once, however often it is tapped)
|   - the chat follows its newest message only while the reader is at the
|     bottom, with a Jump to latest button otherwise; the log announces
|     additions only
|   - Attach is a keyboard-reachable button
|   - the keyboard inset is a layout change with a disposer, released on
|     remount; a Retry keeps words typed after the failure
|   - haptics on activation only; the segment scroll can be uninstalled
|
| No fixed sleeps over a few ms: every wait is test/helpers/wait-for.js.
|--------------------------------------------------------------------------
*/

const path = require("path");
const fs = require("fs");
const assert = require("assert");
const { pathToFileURL } = require("url");
const harness = require("./harness");
const { waitFor } = require("../helpers/wait-for");

const browser = harness.createWindow();
harness.installGlobals(browser);

const PUBLIC = harness.PUBLIC_DIR;
const load = file => import(pathToFileURL(path.join(PUBLIC, file)).href);
const byId = id => document.getElementById(id);
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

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


function homeBody() {

    const html = fs.readFileSync(path.join(PUBLIC, "home.html"), "utf8");
    const match = html.match(/<body[^>]*>([\s\S]*)<\/body>/i);

    return (match ? match[1] : html).replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "");
}


/* a visualViewport that records its listeners and can fire resize */
function fakeViewport(height) {

    const listeners = new Map();

    return {
        height,
        offsetTop: 0,
        listeners,
        addEventListener(type, fn) {
            if (!listeners.has(type)) listeners.set(type, new Set());
            listeners.get(type).add(fn);
        },
        removeEventListener(type, fn) {
            listeners.get(type)?.delete(fn);
        },
        count(type) {
            return listeners.get(type)?.size || 0;
        },
        fire(type) {
            for (const fn of [...(listeners.get(type) || [])]) fn();
        }
    };
}


async function boot() {

    const { storage } = harness.createStorage();
    global.localStorage = storage;
    global.StructuredAiTheme = { get: () => "system", cycle: () => {} };
    global.innerHeight = 900;

    const viewport = fakeViewport(900);
    Object.defineProperty(global, "visualViewport", { configurable: true, value: viewport });

    const now = new Date().toISOString();
    const { fetch, posted, replies } = harness.createFetch(url =>
        url === "/api/dashboard"
            ? { sections: [], errors: [], can_edit: false }
            : url === "/api/projects"
                ? { projects: [] }
                : url === "/api/health"
                    ? { status: "ok", gateway: { active_runs: 0 } }
                    : url === "/api/conversations"
                        ? { conversations: [] }
                        : url === "/api/chats"
                            ? { chats: [{ id: "c-1", title: "Long thread", updated_at: now, messages: 3 }] }
                            : url === "/api/chats/models"
                                ? { groups: [] }
                                : url === "/api/chats/c-1"
                                    ? { chat: { id: "c-1", title: "Long thread", messages: [
                                        { id: "m-1", role: "user", content: "one" },
                                        { id: "m-2", role: "assistant", content: "two" },
                                        { id: "m-3", role: "user", content: "three" }
                                    ] } }
                                    : { values: [] });

    global.fetch = fetch;
    global.EventSource = class { constructor(url) { this.url = url; } close() {} };

    document.body.innerHTML = homeBody();

    await load("home/home.js");

    return { posted, replies, viewport };
}


/* happy-dom has no layout: give the log the numbers a real one would have */
function layout(element, { scrollHeight, clientHeight }) {

    Object.defineProperty(element, "scrollHeight", { configurable: true, get: () => scrollHeight });
    Object.defineProperty(element, "clientHeight", { configurable: true, get: () => clientHeight });
}


async function main() {

    console.log("home page: review follow-ups");

    const { posted, replies, viewport } = await boot();

    await test("Quick chat switches to the Chat tab in place, without loading a page (review #21)", async () => {

        await waitFor(() => document.querySelector(".home-action"), { label: "the dashboard" });

        const quick = [...document.querySelectorAll(".home-action")].find(action => action.textContent.includes("Quick chat"));
        const event = new window.MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
        quick.dispatchEvent(event);

        assert.strictEqual(event.defaultPrevented, true, "the link does not navigate");
        assert.strictEqual(document.body.dataset.tab, "chat");
        assert.strictEqual(byId("homePanelChat").hidden, false);
        assert.strictEqual(location.search, "?tab=chat", "the URL still follows the tab");
    });

    await test("the chat log announces additions only, per conversation (review #14)", async () => {

        await waitFor(() => document.querySelectorAll(".chat-messages .chat-message").length === 3, { label: "the chat opening" });

        const log = document.querySelector(".chat-messages");
        assert.strictEqual(log.getAttribute("role"), "log");
        assert.strictEqual(log.getAttribute("aria-live"), "polite");
        assert.strictEqual(log.getAttribute("aria-relevant"), "additions");
    });

    await test("scrolled up, the log is not pulled down and Jump to latest appears; it brings the reader back (review #14)", async () => {

        const log = document.querySelector(".chat-messages");
        layout(log, { scrollHeight: 2000, clientHeight: 500 });

        log.scrollTop = 1500;
        log.dispatchEvent(new window.Event("scroll"));
        await tick();
        assert.strictEqual(document.querySelector(".chat-jump"), null, "no button at the bottom");

        log.scrollTop = 200;
        log.dispatchEvent(new window.Event("scroll"));
        await waitFor(() => document.querySelector(".chat-jump"), { label: "the Jump to latest button" });

        /* the keyboard opening shrinks the list: a reader scrolled up stays put */
        global.innerHeight = 900;
        viewport.height = 600;
        viewport.fire("resize");
        await tick();
        await tick();
        assert.strictEqual(log.scrollTop, 200, "a layout change does not yank the reader down");

        document.querySelector(".chat-jump").dispatch("click");
        await waitFor(() => log.scrollTop === 2000, { label: "the log scrolled to its end" });
        await waitFor(() => !document.querySelector(".chat-jump"), { label: "the button going away" });

        viewport.height = 900;
        viewport.fire("resize");
    });

    await test("the follower: new content while scrolled up marks it unseen, a forced scroll goes to the end", async () => {

        const { createFollower, isNearBottom } = await load("home/chat-follow.js");
        const list = { scrollHeight: 1000, clientHeight: 400, scrollTop: 0 };
        let draws = 0;
        const follow = createFollower({ list: () => list, redraw: () => { draws += 1; } });

        assert.strictEqual(isNearBottom({ scrollHeight: 1000, clientHeight: 400, scrollTop: 560 }), true, "within 48px");
        assert.strictEqual(isNearBottom({ scrollHeight: 1000, clientHeight: 400, scrollTop: 100 }), false);

        follow.onScroll({ currentTarget: list });
        assert.strictEqual(follow.view.atBottom, false);

        follow.toEnd();
        await tick();
        assert.strictEqual(list.scrollTop, 0, "not pulled down");
        assert.strictEqual(follow.view.unseen, true, "the button gets its dot");

        follow.toEnd({ force: true });
        await tick();
        assert.strictEqual(list.scrollTop, 1000, "the reader's own action goes to the end");
        assert.deepStrictEqual(follow.view, { atBottom: true, unseen: false });
        assert.ok(draws >= 2);
    });

    await test("Attach is a real button that opens the hidden file input (review #15)", async () => {

        const attach = document.querySelector(".chat-composer .chat-tool.attach");
        assert.strictEqual(attach.tagName, "BUTTON", "a button, reachable with Tab");
        assert.strictEqual(attach.getAttribute("type"), "button", "it never submits the form");
        assert.strictEqual(attach.getAttribute("aria-label"), "Attach files");
        assert.notStrictEqual(attach.getAttribute("tabindex"), "-1");

        const input = document.querySelector(".chat-composer .chat-file-input");
        assert.ok(input, "the file input is there");
        assert.strictEqual(input.getAttribute("tabindex"), "-1", "the hidden input is not a second tab stop");

        let opened = 0;
        input.click = () => { opened += 1; };
        attach.dispatch("click");
        assert.strictEqual(opened, 1, "the button opens the file picker");
    });

    await test("the composer is attach | message | send; chips live in the empty state (HC-1..HC-3)", async () => {

        const { render } = await load("vendor/preact.module.js");
        const { html } = await load("home/api.js");
        const { Composer } = await load("home/chat-composer.js");
        const host = document.createElement("div");
        const noop = () => {};

        render(html`<${Composer} sending=${false} error="" files=${[]}
            onSend=${noop} onRetry=${null} onRemoveFile=${noop}
            onAddFiles=${noop} onKeyDown=${noop} onPaste=${noop} />`, host);

        const form = host.querySelector(".chat-composer");
        const visible = [...form.children].filter(node => !node.hidden && node.tagName !== "INPUT");
        assert.deepStrictEqual(visible.map(node => node.className), ["chat-tool attach", "chat-input", "chat-tool send"]);
        assert.strictEqual(form.querySelector(".chat-input").getAttribute("rows"), "1");
        assert.strictEqual(form.querySelector("select"), null, "no model select in the row");
        assert.strictEqual(form.querySelector(".chat-suggestions"), null, "no chips inside the form");

        const css = fs.readFileSync(path.join(PUBLIC, "styles", "home.css"), "utf8");
        assert.match(css, /grid-template-columns: auto minmax\(0, 1fr\) auto;/, "the message box takes the free column");
        render(null, host);
    });

    await test("the keyboard inset is layout, not a transform, and its listeners are released (review #13, #23)", async () => {

        const { hugViewport } = await load("home/chat-composer.js");
        const element = document.createElement("div");
        const local = fakeViewport(900);
        Object.defineProperty(global, "visualViewport", { configurable: true, value: local });

        const insets = [];
        const dispose = hugViewport(element, inset => insets.push(inset));
        assert.strictEqual(local.count("resize"), 1);

        local.height = 560;
        local.fire("resize");
        assert.strictEqual(element.style.getPropertyValue("--kb"), "340px");
        assert.strictEqual(element.getAttribute("data-kb"), "open");
        assert.ok(document.body.classList.contains("kb-open"));
        assert.deepStrictEqual(insets, [0, 340], "onChange runs when the inset changes");

        dispose();
        assert.strictEqual(local.count("resize"), 0, "resize listener removed");
        assert.strictEqual(local.count("scroll"), 0, "scroll listener removed");
        assert.ok(!document.body.classList.contains("kb-open"));

        Object.defineProperty(global, "visualViewport", { configurable: true, value: viewport });

        const css = ["home-mobile.css", "home-mobile-chat.css"].map(file => fs.readFileSync(path.join(PUBLIC, "styles", file), "utf8")).join("\n");
        assert.doesNotMatch(css, /translateY\(calc\(-1 \* var\(--kb/, "no visual-only lift");
        assert.match(css, /\.chat-main \{[^}]*padding-bottom: calc\(var\(--sp-2\) \+ var\(--kb, 0px\)\)/, "the inset pads the chat column");
    });

    await test("remounting the chat releases the previous keyboard listeners (review #23)", async () => {

        const chat = await load("home/chat.js");
        assert.strictEqual(viewport.count("resize"), 1, "the mounted chat listens once");

        await chat.mountChat(byId("homeChat"));
        assert.strictEqual(viewport.count("resize"), 1, "a remount does not stack listeners");

        chat.unmountChat();
        assert.strictEqual(viewport.count("resize"), 0, "unmount removes them");

        await chat.mountChat(byId("homeChat"));
        await waitFor(() => document.querySelector(".chat-input"), { label: "the chat drawn again" });
        assert.strictEqual(viewport.count("resize"), 1);
    });

    await test("a successful Retry keeps words typed after the failure (review #10 on Home)", async () => {

        replies.set("POST /api/chats/c-1/messages", { __status: 500, body: { error: "provider down" } });

        const box = () => document.querySelector(".chat-input");
        await waitFor(() => box(), { label: "the composer" });
        box().value = "first try";
        document.querySelector(".chat-composer").dispatch("submit");
        await waitFor(() => document.querySelector(".chat-retry"), { label: "the Retry button" });
        assert.strictEqual(box().value, "first try", "the failed text comes back");

        box().value = "my next question";
        replies.set("POST /api/chats/c-1/messages", { chat: { id: "c-1", title: "Long thread", messages: [{ id: "m-9", role: "assistant", content: "ok" }] } });
        document.querySelector(".chat-retry").dispatch("click");

        await waitFor(() => !document.querySelector(".chat-error"), { label: "the retry succeeding" });
        const sends = posted.filter(request => request.method === "POST" && request.url === "/api/chats/c-1/messages");
        assert.strictEqual(sends[sends.length - 1].body.content, "first try", "Retry sends the failed message");
        assert.strictEqual(box().value, "my next question", "the new draft is not erased");
    });

    await test("sheet.close() resolves after its Back popstate; isSheetPopState is clear by then (sheet review)", async () => {

        const { createSheet, isSheetPopState } = await load("ui/sheet.js");
        const order = [];

        history.back = () => {
            setTimeout(() => {
                order.push("popstate");
                window.dispatchEvent(new window.PopStateEvent("popstate", { state: null }));
            }, 20);
        };

        try {
            const sheet = createSheet({ title: "T", content: document.createElement("div"), onClose: () => order.push("onClose") });
            sheet.open();
            assert.strictEqual(isSheetPopState({ state: null }), true, "the open sheet owns the pops");

            const closing = sheet.close();
            assert.strictEqual(sheet.close(), closing, "a second close returns the same promise");
            await closing;
            order.push("resolved");

            assert.deepStrictEqual([...order].sort(), ["onClose", "popstate", "resolved"].sort());
            assert.strictEqual(order[order.length - 1], "resolved", "only after the sheet is gone and its pop has landed");
            assert.strictEqual(isSheetPopState({ state: null }), false, "the page handles the next pop again");
            assert.strictEqual(document.querySelector(".s-sheet-backdrop"), null);
        } finally {
            delete history.back;
        }
    });

    await test("a conversation row acts after the sheet closed, and only once for a double tap", async () => {

        const { openConversationSheet } = await load("home/chat-sheet.js");
        const picked = [];
        let popped = false;

        history.back = () => setTimeout(() => {
            popped = true;
            window.dispatchEvent(new window.PopStateEvent("popstate", { state: null }));
        }, 15);

        try {
            openConversationSheet({
                chats: [{ id: "x-1", title: "Pick me", updated_at: new Date().toISOString() }],
                current: null,
                onPick: id => picked.push({ id, popped, open: Boolean(document.querySelector(".s-sheet-backdrop")) }),
                onNew: () => {},
                trigger: null
            });

            const row = [...document.querySelectorAll(".s-sheet-backdrop .s-row")].find(item => item.textContent.includes("Pick me"));
            row.dispatch("click");
            row.dispatch("click");
            assert.strictEqual(picked.length, 0, "nothing happens before the sheet is gone");

            await waitFor(() => picked.length > 0, { label: "the pick" });
            await waitFor(() => !document.querySelector(".s-sheet-backdrop"), { label: "the sheet gone" });
            assert.deepStrictEqual(picked, [{ id: "x-1", popped: true, open: false }], "one pick, after the popstate");
        } finally {
            delete history.back;
        }
    });

    await test("chat groups follow the calendar day: today, yesterday, previous 7 days, older (review #22)", async () => {

        const { groupOf } = await load("home/chat-sheet.js");
        const now = new Date(2026, 5, 10, 0, 10);
        const at = (...parts) => ({ updated_at: new Date(...parts).toISOString() });

        assert.strictEqual(groupOf(at(2026, 5, 10, 0, 5), now), "TODAY");
        assert.strictEqual(groupOf(at(2026, 5, 9, 23, 50), now), "YESTERDAY", "20 minutes ago, but yesterday");
        assert.strictEqual(groupOf(at(2026, 5, 9, 0, 0), now), "YESTERDAY");
        assert.strictEqual(groupOf(at(2026, 5, 8, 23, 59), now), "PREVIOUS 7 DAYS");
        assert.strictEqual(groupOf(at(2026, 5, 3, 0, 0), now), "PREVIOUS 7 DAYS");
        assert.strictEqual(groupOf(at(2026, 5, 2, 23, 0), now), "OLDER");
        assert.strictEqual(groupOf({ updated_at: "garbage" }, now), "OLDER");
        assert.strictEqual(groupOf({ updated_at: "garbage", pinned: true }, now), "PINNED");
    });

    await test("haptics fire on activation, not on every touch that starts a scroll (review #23)", async () => {

        const { pressable } = await load("ui/pressable.js");
        const calls = [];
        Object.defineProperty(navigator, "vibrate", { configurable: true, value: pattern => calls.push(pattern) });

        try {
            const el = pressable(document.createElement("div"));
            el.dispatch("pointerdown");
            assert.ok(el.classList.contains("is-pressed"), "the pressed state still shows at once");
            assert.strictEqual(calls.length, 0, "no buzz on pointerdown");
            el.dispatch("pointercancel");
            assert.ok(!el.classList.contains("is-pressed"));

            el.dispatch("click");
            assert.strictEqual(calls.length, 1, "one buzz on activation");

            el.disposePressable();
            el.dispatch("click");
            assert.strictEqual(calls.length, 1, "disposed: silent");
            assert.ok(!el.classList.contains("s-pressable"));
        } finally {
            delete navigator.vibrate;
        }
    });

    await test("the segment scroll returns a disposer that removes its listener (review #23)", async () => {

        const { installSegmentScroll } = await load("ui/segment.js");
        const dispose = installSegmentScroll(document);
        assert.strictEqual(installSegmentScroll(document), dispose, "installed once: the same disposer");

        const row = document.createElement("div");
        row.className = "segmented";
        const segment = document.createElement("button");
        segment.className = "segment";
        let scrolled = 0;
        segment.scrollIntoView = () => { scrolled += 1; };
        row.append(segment);
        document.body.append(row);

        segment.dispatch("click");
        assert.strictEqual(scrolled, 1);

        dispose();
        segment.dispatch("click");
        assert.strictEqual(scrolled, 1, "removed");

        installSegmentScroll(document);
        segment.dispatch("click");
        assert.strictEqual(scrolled, 2, "can be installed again");
        row.remove();
    });

    const failed = results.filter(item => !item.ok);
    console.log(`\n${results.length - failed.length}/${results.length} passed`);
    process.exit(failed.length === 0 ? 0 : 1);
}


main();
