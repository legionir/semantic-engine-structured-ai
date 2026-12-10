"use strict";

/*
|--------------------------------------------------------------------------
| Home chat: a long error stays compact and can be dismissed
|--------------------------------------------------------------------------
|
| A provider error can run to several paragraphs. The banner above the
| composer caps its text (it scrolls inside) and × hides it; the failed
| message is still in the box, so it can be sent again.
|
| No fixed sleeps: every wait is test/helpers/wait-for.js.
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

const results = [];

async function test(name, fn) {
    try {
        await fn();
        results.push(true);
        console.log(`  ok   ${name}`);
    } catch (error) {
        results.push(false);
        console.log(`  FAIL ${name}`);
        console.log(`       ${error.message}`);
        if (process.env.UI_TRACE) console.log(error.stack);
    }
}


const CHAT = { id: "c-1", title: "Thread", messages: [{ id: "m-1", role: "assistant", content: "hi" }] };
const LONG = "Rate limit exceeded: free-models-per-day. ".repeat(40);


async function main() {

    console.log("home chat: a long error is capped and dismissible");

    const { storage } = harness.createStorage();
    global.localStorage = storage;
    Object.defineProperty(global, "visualViewport", { configurable: true, value: undefined });

    const { fetch, replies } = harness.createFetch(url =>
        url === "/api/chats"
            ? { chats: [{ id: "c-1", title: "Thread", updated_at: new Date().toISOString() }] }
            : url === "/api/chats/models"
                ? { groups: [] }
                : url === "/api/chats/c-1"
                    ? { chat: CHAT }
                    : {});
    global.fetch = fetch;

    const host = document.createElement("div");
    document.body.append(host);

    const chat = await load("home/chat.js");
    await chat.mountChat(host);
    await waitFor(() => host.querySelectorAll(".chat-message").length === 1, { label: "the chat opening" });

    await test("× hides a long error banner, Retry sits beside it, the text stays in the box", async () => {

        replies.set("POST /api/chats/c-1/messages", { __status: 500, body: { error: LONG } });

        host.querySelector(".chat-input").value = "will fail";
        host.querySelector(".chat-composer").dispatch("submit");
        await waitFor(() => host.querySelector(".chat-error"), { label: "the error banner", timeoutMs: 2000 });

        const banner = host.querySelector(".chat-error");
        assert.ok(banner.querySelector(".chat-retry"), "Retry is in the banner");

        const close = banner.querySelector(".chat-error-dismiss");
        assert.ok(close, "the banner has a close button");
        assert.strictEqual(close.getAttribute("aria-label"), "Dismiss the error");
        assert.strictEqual(close.getAttribute("type"), "button", "× never submits the form");

        close.dispatch("click");
        await waitFor(() => !host.querySelector(".chat-error"), { label: "the banner hiding", timeoutMs: 2000 });
        assert.strictEqual(host.querySelector(".chat-input").value, "will fail", "the failed text stays in the box");
    });

    await test("the banner text is capped and the × is a 44px target, from tokens", () => {

        const css = fs.readFileSync(path.join(PUBLIC, "styles", "home-mobile-chat.css"), "utf8");
        assert.match(css, /\.chat-error-text \{[^}]*max-height: 30vh;[^}]*overflow-y: auto/, "long text scrolls inside the banner");
        assert.match(css, /\.chat-error \.chat-error-dismiss \{[^}]*min-width: var\(--tap-min\);[^}]*min-height: var\(--tap-min\)/);
    });

    chat.unmountChat();

    const passed = results.filter(Boolean).length;
    console.log(`\n${passed}/${results.length} passed`);
    process.exit(passed === results.length ? 0 : 1);
}


main().catch(error => {
    console.error(error);
    process.exit(1);
});
