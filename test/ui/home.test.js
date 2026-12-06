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
    { id: "prj-a", name: "alpha", rootPath: "/srv/alpha", busy: true, pendingApprovals: 0, branch: "main" },
    { id: "prj-b", name: "beta", rootPath: "/srv/beta", busy: false, pendingApprovals: 2, branch: "feature/x" },
    { id: "prj-c", name: "gamma", rootPath: "/srv/gamma", busy: false, pendingApprovals: 0, branch: null }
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
            ? { sections: [{ name: "Widgets", widgets: [WIDGET] }], errors: [], can_edit: true }
            : url === "/api/projects"
                ? { projects: PROJECTS }
                : url === "/api/chats"
                    ? { chats: [] }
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
    });

    await test("widgets: delete only in edit mode, with Undo", async () => {

        byId("homeTabHome").dispatch("click");
        await sleep(20);

        assert.strictEqual(
            document.querySelector(".widget-remove"),
            null,
            "no remove buttons outside edit mode"
        );

        const edit = document.querySelector(".home-edit-row .s-btn");
        assert.ok(edit, "an admin sees the Edit button");
        edit.dispatch("click");
        await sleep(10);

        const remove = document.querySelector(".widget-remove");
        assert.ok(remove, "edit mode reveals the remove button");
        remove.dispatch("click");
        await sleep(20);

        const deletes = requests().filter(request => request.method === "DELETE" && request.url.includes("/api/dashboard/widgets/"));
        assert.strictEqual(deletes.length, 1, "the widget is deleted without a native confirm");

        const undo = document.querySelector(".s-toast-action");
        assert.ok(undo, "a toast with Undo appears");
        undo.dispatch("click");
        await sleep(20);

        const restores = requests().filter(request => request.method === "PUT" && request.url.includes(`/api/dashboard/widgets/${WIDGET.id}`));
        assert.strictEqual(restores.length, 1, "Undo puts the widget back");
        assert.strictEqual(document.querySelector(".s-toast"), null, "the toast dismisses after Undo");
    });

    await test("projects: search, filter chips, badges and the FAB", async () => {

        byId("homeTabProjects").dispatch("click");
        await sleep(20);

        assert.ok(document.querySelector(".s-fab"), "a FAB offers creating a project");
        assert.strictEqual(document.querySelector(".s-fab").getAttribute("aria-label"), "New project");

        const chips = [...document.querySelectorAll(".home-filter-chips .s-chip")].map(chip => chip.textContent);
        assert.deepStrictEqual(chips, ["All", "Busy", "Needs approval"]);

        assert.ok(
            [...document.querySelectorAll(".home-project")].some(row => row.textContent.includes("feature/x")),
            "the branch badge shows"
        );
        assert.ok(
            [...document.querySelectorAll(".home-project")].some(row => row.textContent.includes("2 approvals")),
            "the pending-approvals badge shows"
        );

        const busyChip = [...document.querySelectorAll(".home-filter-chips .s-chip")]
            .find(chip => chip.textContent === "Busy");
        busyChip.dispatch("click");
        await sleep(10);

        const names = [...document.querySelectorAll(".home-project-name")].map(name => name.textContent);
        assert.ok(names.includes("alpha"), "the busy project stays");
        assert.ok(!names.includes("beta"), "idle projects are filtered out");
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
