"use strict";

/*
|--------------------------------------------------------------------------
| Home chat: error banner, Send/Stop and the typing indicator (HC-4)
|--------------------------------------------------------------------------
|
|   - the error is a banner directly above the composer row, after the
|     draft files, with Retry inside it
|   - while a message is out Send becomes Stop; Stop posts
|     /api/chats/:id/stop and the chat comes back with the stopped note
|   - a typing indicator (role=status) replaces the "Thinking…" bubble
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


function deferred() {

    let resolve;
    const promise = new Promise(done => { resolve = done; });

    return { promise, resolve };
}


const CHAT = { id: "c-1", title: "Thread", messages: [{ id: "m-1", role: "assistant", content: "hi" }] };


async function main() {

    console.log("home chat: Stop, error banner, typing (HC-4)");

    const { storage } = harness.createStorage();
    global.localStorage = storage;
    Object.defineProperty(global, "visualViewport", { configurable: true, value: undefined });

    const { fetch, posted, replies } = harness.createFetch(url =>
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

    const box = () => host.querySelector(".chat-input");
    const button = () => host.querySelector(".chat-composer button:last-of-type");

    await test("while a message is out, Send is Stop and a typing indicator replaces Thinking…", async () => {

        const answer = deferred();
        replies.set("POST /api/chats/c-1/messages", answer.promise);

        assert.strictEqual(button().className, "chat-tool send");
        box().value = "a long question";
        host.querySelector(".chat-composer").dispatch("submit");

        await waitFor(() => host.querySelector(".chat-tool.stop"), { label: "the Stop button" });
        assert.strictEqual(host.querySelector(".chat-tool.send"), null, "Send is gone while sending");
        assert.strictEqual(button().getAttribute("type"), "button", "Stop never submits the form");
        assert.strictEqual(button().getAttribute("aria-label"), "Stop answering");

        const typing = host.querySelector(".chat-typing");
        assert.ok(typing, "the typing indicator is shown");
        assert.strictEqual(typing.getAttribute("role"), "status");
        assert.strictEqual(typing.querySelectorAll(".bubble.typing > span").length, 3, "three dots");
        assert.ok(!host.textContent.includes("Thinking…"), "no Thinking… bubble");

        /* Stop posts /stop; the send then comes back with the stopped note */
        button().dispatch("click");
        await waitFor(() => posted.some(request => request.method === "POST" && request.url === "/api/chats/c-1/stop"), { label: "the stop request" });
        await waitFor(() => button().disabled === true, { label: "Stop disabled while it is asked" });

        button().dispatch("click");
        await new Promise(resolve => setTimeout(resolve, 0));
        assert.strictEqual(posted.filter(request => request.url === "/api/chats/c-1/stop").length, 1, "a second tap does not post again");

        answer.resolve({ chat: { ...CHAT, messages: [...CHAT.messages,
            { id: "m-2", role: "user", content: "a long question" },
            { id: "m-3", role: "error", content: "Stopped: the answer was not waited for.", stopped: true }] } });

        await waitFor(() => host.querySelector(".chat-tool.send"), { label: "Send coming back" });
        assert.strictEqual(host.querySelector(".chat-typing"), null, "the indicator goes away");
        assert.ok(host.querySelector(".chat-message.error").textContent.includes("Stopped"), "the stopped note is shown");
        assert.strictEqual(button().disabled, false, "Send is enabled again");
    });

    await test("the error is a banner directly above the composer, after the draft files, with Retry", async () => {

        replies.set("POST /api/chats/c-1/messages", { __status: 500, body: { error: "provider down" } });

        box().value = "will fail";
        host.querySelector(".chat-composer").dispatch("submit");
        await waitFor(() => host.querySelector(".chat-error"), { label: "the error banner" });

        const banner = host.querySelector(".chat-error");
        assert.strictEqual(banner.getAttribute("role"), "alert");
        assert.ok(banner.querySelector(".chat-retry"), "Retry sits inside the banner");
        assert.strictEqual(banner.nextElementSibling, host.querySelector(".chat-composer"), "directly above the composer");
        assert.ok(host.querySelector(".chat-tool.send"), "Send is back after the failure");

        /* with draft files: files, then the banner, then the row */
        const { Composer } = await load("home/chat-composer.js");
        const { render } = await load("vendor/preact.module.js");
        const { html } = await load("home/api.js");
        const local = document.createElement("div");
        const noop = () => {};
        render(html`<${Composer} sending=${false} error="provider down" files=${[{ name: "notes.txt", size: 5 }]}
            onSend=${noop} onRetry=${noop} onRemoveFile=${noop} onAddFiles=${noop} onKeyDown=${noop} onPaste=${noop} />`, local);
        assert.deepStrictEqual([...local.children].map(node => node.className.split(" ").pop()), ["chat-draft-files", "chat-error", "chat-composer"]);
        render(null, local);

        const css = fs.readFileSync(path.join(PUBLIC, "styles", "home-mobile-chat.css"), "utf8");
        assert.match(css, /\.chat-main > \.chat-error \{[^}]*border: 1px solid var\(--s-bad-line\)/, "a compact banner");
        assert.match(css, /html\[data-effective-motion="reduced"\] \.bubble\.typing > span \{ animation: none/, "the dots hold still for reduced motion");
    });

    await test("a late send failure belongs to its chat and never replaces the next draft", async () => {
        const failure = deferred();
        replies.set("GET /api/chats", { chats: [CHAT, { id: "c-2", title: "Neighbor" }] });
        replies.set("GET /api/chats/c-2", { chat: { id: "c-2", title: "Neighbor", messages: [] } });
        const original = global.fetch;
        global.fetch = (url, options) => url === "/api/chats/c-1/messages" && options?.method === "POST"
            ? failure.promise : original(url, options);
        try {
            await chat.mountChat(host);
            const choose = title => [...host.querySelectorAll(".chat-list-item")].find(item => item.textContent.includes(title)).dispatch("click");
            box().value = "submitted in Thread";
            host.querySelector(".chat-composer").dispatch("submit");
            await waitFor(() => host.querySelector(".chat-tool.stop"), { label: "Thread's in-flight request" });
            box().value = "next draft in Thread";
            choose("Neighbor");
            await waitFor(() => host.querySelector(".chat-picker-title").textContent === "Neighbor", { label: "Neighbor selected" });
            assert.equal(host.querySelector(".chat-tool.stop"), null);
            box().value = "draft in Neighbor";
            const previousLists = posted.filter(item => item.url === "/api/chats" && item.method === "GET").length;
            failure.resolve({ ok: false, status: 500, json: async () => ({ error: "Thread write unavailable" }) });
            await waitFor(() => posted.filter(item => item.url === "/api/chats" && item.method === "GET").length > previousLists, { label: "refresh after the failed send" });
            assert.equal(box().value, "draft in Neighbor");
            assert.doesNotMatch(host.textContent, /Thread write unavailable/);
            choose("Thread");
            await waitFor(() => host.querySelector(".chat-error")?.textContent.includes("Thread write unavailable"), { label: "failed send shown back in Thread" });
            assert.equal(box().value, "next draft in Thread");
            assert.ok(host.querySelector(".chat-retry"));
        } finally {
            global.fetch = original;
        }
    });

    await test("the Composer shows Stop only when given onStop, and Stop calls it", async () => {

        const before = posted.length;
        const { Composer } = await load("home/chat-composer.js");
        const { render } = await load("vendor/preact.module.js");
        const { html } = await load("home/api.js");
        const local = document.createElement("div");
        let stops = 0;
        const noop = () => {};

        render(html`<${Composer} sending=${true} stopping=${false} error="" files=${[]} onSend=${noop}
            onStop=${() => { stops += 1; }} onRetry=${null} onRemoveFile=${noop} onAddFiles=${noop}
            onKeyDown=${noop} onPaste=${noop} />`, local);
        local.querySelector(".chat-tool.stop").dispatch("click");
        assert.strictEqual(stops, 1, "the Composer's Stop calls onStop");

        render(html`<${Composer} sending=${true} error="" files=${[]} onSend=${noop}
            onRetry=${null} onRemoveFile=${noop} onAddFiles=${noop} onKeyDown=${noop} onPaste=${noop} />`, local);
        assert.ok(local.querySelector(".chat-tool.send[disabled]"), "without onStop the old disabled Send stays");
        render(null, local);
        assert.strictEqual(posted.length, before, "nothing was posted");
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
