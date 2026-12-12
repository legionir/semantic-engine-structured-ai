"use strict";

/*
|--------------------------------------------------------------------------
| Home page: tabbed shell, edit mode, projects, chat sheet (UI-1.x)
|--------------------------------------------------------------------------
|
| The home page boots for real in a happy-dom window: home.html's body,
| home.js and the modules it imports, with fetch and EventSource stubbed.
| It pins what phase 1 promised: the Home · Chat · Projects order, each
| tab's scroll coming back where it was left, the menu sheet answering
| the Android Back button, widget delete only in edit mode with Undo,
| project badges and filters, and a failed send offering Retry.
|--------------------------------------------------------------------------
*/

const path = require("path");
const assert = require("assert");
const { pathToFileURL } = require("url");
const harness = require("./harness");
const { waitFor } = require("../helpers/wait-for");

const browser = harness.createWindow();
harness.installGlobals(browser);

const HOME_DIR = path.join(harness.PUBLIC_DIR, "home");


/* home.html's body, without its scripts */
function homeBody() {

    const html = require("fs").readFileSync(path.join(harness.PUBLIC_DIR, "home.html"), "utf8");

    const match = html.match(/<body[^>]*>([\s\S]*)<\/body>/i);

    return (match ? match[1] : html)
        .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "");
}


const byId = id => document.getElementById(id);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

const WIDGET = {
    id: "sample-weather",
    title: "Weather",
    section: "Widgets",
    display: "block",
    fields: [{ label: "Temp", format: "number" }]
};

const PROJECTS = [
    { id: "prj-a", name: "alpha", rootPath: "/srv/alpha", busy: true, pendingApprovals: 0, branch: "main", updatedAt: new Date().toISOString() },
    { id: "prj-b", name: "beta", rootPath: "/srv/beta", busy: false, pendingApprovals: 2, branch: "feature/x", updatedAt: new Date().toISOString() },
    { id: "prj-c", name: "gamma", rootPath: "/srv/gamma", busy: false, pendingApprovals: 0, branch: null }
];

function daysAgoAtNoon(days) {

    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), now.getDate() - days, 12).toISOString();
}

const CHATS = [
    {
        id: "chat-pin", title: "Fix flaky login test", updated_at: new Date().toISOString(),
        pinned: true, preview: "It's a race: the test clicks Sign in before the listener is up", messages: 4
    },
    {
        id: "chat-today", title: "Mobile header redesign", updated_at: new Date().toISOString(),
        pinned: false, preview: "Compact app bar with project switcher", messages: 2
    },
    {
        /* noon yesterday, by the local calendar: YESTERDAY at any hour the suite runs */
        id: "chat-old", title: "Docker build fails on arm64",
        updated_at: daysAgoAtNoon(1),
        pinned: false, preview: "node-pty needs python3 and make", messages: 7
    },
    {
        id: "chat-week", title: "Rate limiter design", updated_at: daysAgoAtNoon(4),
        pinned: false, preview: "token bucket per project", messages: 3
    },
    {
        id: "chat-ancient", title: "First notes", updated_at: daysAgoAtNoon(40),
        pinned: false, preview: "hello", messages: 1
    }
];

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


async function boot() {

    const { store, storage } = harness.createStorage();
    global.localStorage = storage;
    global.StructuredAiTheme = { get: () => "system", cycle: () => {} };

    /* present before anything mounts, the way a phone browser is */
    global.innerHeight = 900;
    Object.defineProperty(global, "visualViewport", {
        configurable: true,
        value: {
            height: 400,
            offsetTop: 0,
            addEventListener() {},
            removeEventListener() {}
        }
    });

    const { fetch, posted, replies } = harness.createFetch(url =>
        url === "/api/dashboard"
            ? { sections: [{ name: "Widgets", widgets: [WIDGET] }], errors: [], dir: "/srv/main/widgets", can_edit: true }
            : url === "/api/projects"
                ? { projects: PROJECTS }
                : url === "/api/health"
                    ? { status: "ok", gateway: { active_runs: 1 }, sandbox: { mode: "workspace", network: "off" }, counts: { ok: 2, degraded: 0, down: 0 } }
                    : url === "/api/conversations"
                        ? { conversations: [{ project_id: "prj-a", status: "running", task: "Refactor auth middleware", started_at: new Date().toISOString(), pending_approvals: 0, plan: { done: 4, total: 8, in_progress: 1, complete: false } }] }
                        : url === "/api/chats"
                            ? { chats: CHATS }
                            : url === "/api/chats/models"
                                ? { groups: [] }
                                : { values: [] });

    global.fetch = fetch;

    global.EventSource = class {
        constructor(url) { this.url = url; }
        close() {}
    };

    document.body.innerHTML = homeBody();

    await import(pathToFileURL(path.join(HOME_DIR, "home.js")).href);

    return { posted, replies };
}


async function main() {

    console.log("home page shell");

    const { posted, replies } = await boot();
    const requests = () => posted;

    await test("tabs read Home · Chat · Projects and the URL follows", async () => {

        const order = [...document.querySelectorAll(".home-tab")].map(tab => tab.dataset.tab);
        assert.deepStrictEqual(order, ["home", "chat", "projects"]);

        byId("homeTabChat").dispatch("click");
        await sleep(10);

        assert.strictEqual(document.body.dataset.tab, "chat");
        assert.strictEqual(byId("homePanelHome").hidden, true);
        assert.strictEqual(byId("homePanelChat").hidden, false);
    });

    await test("each tab keeps its scroll position (U11)", async () => {

        byId("homeTabHome").dispatch("click");
        await sleep(10);

        byId("homePanelHome").scrollTop = 120;

        byId("homeTabProjects").dispatch("click");
        await sleep(20);

        byId("homeTabHome").dispatch("click");
        await sleep(10);

        assert.strictEqual(byId("homePanelHome").scrollTop, 120, "Home should come back to its scroll");
    });

    await test("the avatar opens the menu sheet; Back closes it and focus returns", async () => {

        /* review #5: the sheet's own history entry is not a tab change,
           so closing it must not reset the tab's scroll */
        byId("homePanelHome").scrollTop = 77;

        byId("homeAvatar").dispatch("click");

        const backdrop = document.querySelector(".s-sheet-backdrop");
        assert.ok(backdrop, "the menu sheet should be open");
        assert.ok(
            [...backdrop.querySelectorAll(".s-row-title")].some(row => row.textContent === "Open console"),
            "the sheet should offer the console"
        );

        byId("homeAvatar").focus?.();
        window.dispatch("popstate");
        await waitFor(() => !document.querySelector(".s-sheet-backdrop"), { label: "the menu sheet closing on Back" });

        assert.strictEqual(document.querySelector(".s-sheet-backdrop"), null, "Back should close the sheet");
        assert.strictEqual(document.activeElement, byId("homeAvatar"), "focus should return to the avatar");
        assert.strictEqual(byId("homePanelHome").scrollTop, 77, "closing the sheet keeps the tab's scroll");
        assert.strictEqual(document.body.dataset.tab || "home", "home", "closing the sheet keeps the tab");
    });

    await test("widgets: delete only in edit mode, with Undo", async () => {

        byId("homeTabHome").dispatch("click");
        await sleep(20);

        assert.strictEqual(
            document.querySelector(".widget-remove"),
            null,
            "no remove buttons outside edit mode"
        );

        const header = document.querySelector(".home-widgets-header");
        assert.strictEqual(header.querySelector("h2").textContent, "Widgets");
        assert.strictEqual(document.querySelector("#homeWidgets .home-section-title"), null, "the default group does not repeat the title");
        assert.doesNotMatch(byId("homeWidgets").textContent, /\/srv\/main\/widgets/);
        const edit = header.querySelector(".home-widgets-edit");
        assert.strictEqual(edit.getAttribute("aria-label"), "Edit widgets");
        assert.strictEqual(edit.getAttribute("aria-pressed"), "false");
        assert.ok(edit.querySelector("svg"), "Edit uses an icon");
        edit.dispatch("click");
        await sleep(10);
        assert.strictEqual(edit.getAttribute("aria-pressed"), "true");
        assert.strictEqual(edit.title, "Done editing widgets");

        const remove = document.querySelector(".widget-remove");
        assert.ok(remove, "edit mode reveals the remove button");
        remove.dispatch("click");
        await sleep(20);

        const deletes = requests().filter(request => request.method === "DELETE" && request.url.includes("/api/dashboard/widgets/"));
        assert.strictEqual(deletes.length, 1, "the widget is deleted without a native confirm");

        const undo = document.querySelector(".s-toast-action");
        assert.ok(undo, "a toast with Undo appears");
        const listsBefore = requests().filter(request => request.method === "GET" && request.url.startsWith("/api/dashboard")).length;
        undo.dispatch("click");
        await sleep(20);

        const listsAfter = requests().filter(request => request.method === "GET" && request.url.startsWith("/api/dashboard")).length;
        assert.ok(listsAfter > listsBefore, "Undo reloads the widgets so the widget shows again (review #7)");

        const restores = requests().filter(request => request.method === "PUT" && request.url.includes(`/api/dashboard/widgets/${WIDGET.id}`));
        assert.strictEqual(restores.length, 1, "Undo puts the widget back");
        assert.strictEqual(document.querySelector(".s-toast"), null, "the toast dismisses after Undo");
        edit.dispatch("click");
        await waitFor(() => !document.querySelector(".widget-remove"), { label: "Edit mode closing" });
        assert.strictEqual(edit.getAttribute("aria-pressed"), "false");
    });

    await test("home: greeting, status chips, quick actions and the Continue card", async () => {

        await waitFor(() => document.querySelector(".home-greeting-ask"), { label: "the dashboard mounting" });

        assert.match(document.querySelector(".home-greeting-hello").textContent, /^Good (morning|afternoon|evening|night)\.$/);
        assert.match(document.querySelector(".home-greeting-ask").textContent, /What should we/);

        const chips = [...document.querySelectorAll(".home-chip")].map(chip => chip.textContent.trim());
        assert.ok(chips.some(text => text === "Server healthy"), "the health chip shows");
        assert.ok(chips.some(text => text.includes("1 run")), "the active-runs chip shows");

        const actions = [...document.querySelectorAll(".home-action")].map(action => action.textContent.trim());
        assert.deepStrictEqual(actions, ["New task", "Quick chat", "New project", "Terminal"]);
        /* review #21: each opens the console at what it names, not bare /console */
        const hrefs = [...document.querySelectorAll(".home-action")].map(action => action.getAttribute("href"));
        assert.deepStrictEqual(hrefs, ["/console?open=new-task", "/?tab=chat", "/console?open=new-project", "/console?open=terminal"]);

        await waitFor(() => document.querySelector(".home-continue-card"), { label: "the Continue card" });
        const card = document.querySelector(".home-continue-card");
        assert.match(card.textContent, /Refactor auth middleware/);
        assert.match(card.textContent, /step 5 of 8/);
        assert.strictEqual(card.getAttribute("href"), "/console?project=prj-a");
    });

    await test("projects: search, count chips, state badges and the FAB", async () => {

        byId("homeTabProjects").dispatch("click");
        await sleep(20);

        assert.ok(document.querySelector(".s-fab"), "a FAB offers creating a project");
        assert.strictEqual(document.querySelector(".s-fab").getAttribute("aria-label"), "New project");

        const search = document.querySelector(".home-search");
        assert.ok(search, "the search field is always there");
        assert.strictEqual(search.getAttribute("placeholder"), "Search projects");

        const chips = [...document.querySelectorAll(".home-filter-chips .s-chip")]
            .map(chip => chip.textContent.replace(/\s+/g, " ").trim());
        assert.deepStrictEqual(chips, ["All 3", "Running 1", "Waiting 1", "Recent 2"]);

        assert.ok(
            [...document.querySelectorAll(".home-project-row")].some(row => row.textContent.includes("Running")),
            "the Running badge shows"
        );
        assert.ok(
            [...document.querySelectorAll(".home-project-row")].some(row => row.textContent.includes("Needs approval")),
            "the Needs-approval badge shows"
        );
        const beta = document.querySelector('.home-project-row[href="/console?project=prj-b"]');
        assert.ok(beta.textContent.includes("feature/x"), "the branch shows as the row's subtitle");
        assert.strictEqual(beta.hasAttribute("title"), false, "the project path is not shown as a tooltip");
        assert.doesNotMatch(beta.textContent, /\/srv\/beta/);

        const runningChip = [...document.querySelectorAll(".home-filter-chips .s-chip")]
            .find(chip => chip.textContent.includes("Running"));
        runningChip.dispatch("click");
        await sleep(10);

        const names = [...document.querySelectorAll(".home-project-name")].map(name => name.textContent);
        assert.ok(names.includes("alpha"), "the running project stays");
        assert.ok(!names.includes("beta"), "idle projects are filtered out");
    });

    await test("chat: the conversation sheet groups PINNED, TODAY, YESTERDAY, PREVIOUS 7 DAYS and OLDER with previews (review #22)", async () => {

        byId("homeTabChat").dispatch("click");
        await waitFor(() => document.querySelector(".chat-picker-button"), { label: "the chat mounting" });

        document.querySelector(".chat-picker-button").dispatch("click");
        await sleep(10);

        const sheet = document.querySelector(".s-sheet-backdrop");
        assert.ok(sheet, "the conversation sheet opens");

        const groups = [...sheet.querySelectorAll(".chat-sheet-group")].map(heading => heading.textContent);
        assert.deepStrictEqual(groups, ["PINNED", "TODAY", "YESTERDAY", "PREVIOUS 7 DAYS", "OLDER"]);
        const titlesUnder = name => {
            const heading = [...sheet.querySelectorAll(".chat-sheet-group")].find(item => item.textContent === name);
            const titles = [];
            for (let node = heading.nextElementSibling; node && !node.classList.contains("chat-sheet-group"); node = node.nextElementSibling) {
                titles.push(node.querySelector(".s-row-title")?.textContent);
            }
            return titles;
        };
        assert.deepStrictEqual(titlesUnder("YESTERDAY"), ["Docker build fails on arm64"]);
        assert.deepStrictEqual(titlesUnder("PREVIOUS 7 DAYS"), ["Rate limiter design"]);
        assert.deepStrictEqual(titlesUnder("OLDER"), ["First notes"], "a chat from weeks ago is not YESTERDAY");

        const pinnedRow = [...sheet.querySelectorAll(".s-row-title")].find(title => title.textContent === "Fix flaky login test");
        assert.ok(pinnedRow, "the pinned chat is listed");
        const row = pinnedRow.closest(".s-row");
        assert.match(row.querySelector(".s-row-subtitle").textContent, /It's a race/, "the preview shows");

        sheet.querySelector(".chat-sheet-new").dispatch("click");
        await waitFor(() => !document.querySelector(".s-sheet-backdrop"), { label: "the sheet closing" });

        await waitFor(() => requests().some(request => request.method === "POST" && request.url === "/api/chats"),
            { label: "the new chat being created" });
    });

    await test("chat: deleting from the menu hides the chat and offers Undo before any DELETE, no native confirm (F1-5)", async () => {

        replies.set("POST /api/chats", { chat: { id: "c-9", title: "Scratch pad", messages: [] } });
        replies.set("GET /api/chats/c-9", { chat: { id: "c-9", title: "Scratch pad", messages: [] } });
        replies.set("DELETE /api/chats/c-9", { ok: true });

        byId("homeTabChat").dispatch("click");
        await waitFor(() => document.querySelector(".chat-new"), { label: "the chat mounting" });

        document.querySelector(".chat-new").dispatch("click");
        await waitFor(() => requests().some(request => request.method === "POST" && request.url === "/api/chats"),
            { label: "the chat being created" });
        await sleep(20);

        document.querySelector(".chat-tool.menu").dispatch("click");
        await sleep(10);

        const deleteRow = [...document.querySelector(".s-sheet-backdrop").querySelectorAll(".s-row-title")]
            .find(title => title.textContent === "Delete chat").closest(".s-row");
        deleteRow.dispatch("click");
        await waitFor(() => !document.querySelector(".s-sheet-backdrop"), { label: "the sheet closing" });

        await waitFor(() => [...document.querySelectorAll(".s-toast-text")].some(node => /Deleted "Scratch pad"/.test(node.textContent)),
            { label: "the Undo toast" });
        const deletes = () => requests().filter(request => request.method === "DELETE" && request.url === "/api/chats/c-9").length;
        assert.strictEqual(deletes(), 0, "nothing is deleted while Undo is offered");

        assert.ok(!document.querySelector(".chat-sheet-item"), "the menu sheet is gone");
        assert.notStrictEqual(document.querySelector(".chat-picker-title")?.textContent, "Scratch pad", "the chat left the screen");
    });

    await test("chat: long-press a row in the conversation sheet to rename it (F1-5)", async () => {

        replies.set("PUT /api/chats/chat-week/title", { chat: { ...CHATS[3], title: "Limiter notes" } });

        byId("homeTabChat").dispatch("click");
        await waitFor(() => document.querySelector(".chat-picker-button"), { label: "the chat mounting" });
        document.querySelector(".chat-picker-button").dispatch("click");
        await waitFor(() => document.querySelector(".s-sheet-backdrop"), { label: "the sheet" });

        const row = [...document.querySelectorAll(".s-sheet-backdrop .s-row")].find(node => node.textContent.includes("Rate limiter design"));
        row.dispatch("contextmenu");
        const field = document.querySelector(".chat-sheet-rename-input");
        assert.ok(field, "the title becomes a field");
        field.value = "Limiter notes";
        field.closest("form").dispatch("submit");

        await waitFor(() => requests().some(request => request.method === "PUT" && request.url === "/api/chats/chat-week/title"),
            { label: "the rename request" });
        const put = requests().find(request => request.method === "PUT" && request.url === "/api/chats/chat-week/title");
        assert.deepStrictEqual(put.body, { title: "Limiter notes" });
        assert.strictEqual(row.querySelector(".s-row-title").textContent, "Limiter notes");

        document.querySelector(".s-sheet-backdrop").dispatch("click");
        await waitFor(() => !document.querySelector(".s-sheet-backdrop"), { label: "the sheet closing" });
    });

    await test("chat: failed send offers Retry; the composer hugs the keyboard", async () => {

        replies.set("POST /api/chats", { chat: { id: "c-1", title: "New direct chat", messages: [] } });
        replies.set("POST /api/chats/c-1/messages", { __status: 500, body: { error: "provider down" } });

        byId("homeTabChat").dispatch("click");
        await sleep(30);

        const input = document.querySelector(".chat-input");
        assert.ok(input, "the composer is here");

        input.value = "hello there";
        input.dispatch("keydown", { key: "Enter" });
        await sleep(30);

        const failed = requests().filter(request => request.method === "POST" && request.url === "/api/chats/c-1/messages");
        assert.strictEqual(failed.length, 1, "the message went out once");

        const retry = document.querySelector(".chat-retry");
        assert.ok(retry, "a failed send offers Retry");

        replies.set("POST /api/chats/c-1/messages", { chat: { id: "c-1", title: "New direct chat", messages: [{ id: "m-1", role: "assistant", content: "hi" }] } });
        retry.dispatch("click");
        await sleep(30);

        const attempts = requests().filter(request => request.method === "POST" && request.url === "/api/chats/c-1/messages");
        assert.strictEqual(attempts.length, 2, "Retry sends the same message again");
        assert.strictEqual(document.querySelector(".chat-error"), null, "the error clears after a successful retry");
        assert.strictEqual(document.querySelector(".chat-input").value, "", "a successful retry clears the box (review #8)");

        /* review #1: the Send button (the only way to send on touch) clears
           the box and its grown height, as Enter does */
        const box = document.querySelector(".chat-input");
        box.value = "sent by the button";
        box.style.height = "120px";
        document.querySelector(".chat-composer").dispatch("submit");
        await sleep(30);

        const sends = requests().filter(request => request.method === "POST" && request.url === "/api/chats/c-1/messages");
        assert.strictEqual(sends.length, 3, "Send posts the message");
        assert.strictEqual(document.querySelector(".chat-input").value, "", "Send clears the box");
        assert.strictEqual(document.querySelector(".chat-input").style.height, "", "Send resets the grown height");

        const chat = byId("homeChat");
        assert.ok(document.querySelector(".chat-composer"), "the composer is in the document");
        assert.strictEqual(
            chat.style.getPropertyValue("--kb"),
            "500px",
            "the keyboard inset is applied as --kb"
        );
    });

    const failed = results.filter(item => !item.ok);

    console.log(`\n${results.length - failed.length}/${results.length} passed`);

    process.exit(failed.length === 0 ? 0 : 1);
}


main();
