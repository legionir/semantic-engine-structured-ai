"use strict";

/*
|--------------------------------------------------------------------------
| Home chat: a model choice saved before the picker named its provider
|--------------------------------------------------------------------------
|
| Before PR #61 the picker had a "default" group with an empty prefix, so
| "openrouter_p/stealth/tinsel-alpha" (a model of the "unified" provider)
| was saved bare. Its first segment then reads as a provider id and the
| send fails. Loading the groups migrates such a value when exactly one
| provider lists it; otherwise it stays, marked so it never reads like a
| listed option. Its own process, so chat.js starts from the stored value.
| Every wait is test/helpers/wait-for.js.
|--------------------------------------------------------------------------
*/

const path = require("path");
const assert = require("assert");
const { pathToFileURL } = require("url");
const harness = require("./harness");
const { waitFor } = require("../helpers/wait-for");

const browser = harness.createWindow();
harness.installGlobals(browser);

const PUBLIC = harness.PUBLIC_DIR;
const load = file => import(pathToFileURL(path.join(PUBLIC, file)).href);

const MODEL_KEY = "structured-ai.home.chat.model";
const STALE = "openrouter_p/stealth/tinsel-alpha";

const GROUPS = [
    { name: "unified", prefix: "unified", models: [STALE, "shared-model"] },
    { name: "openai", prefix: "openai", models: ["gpt-4o", "shared-model"] }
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


async function main() {

    console.log("home chat model choice");

    const { store, storage } = harness.createStorage();
    store[MODEL_KEY] = STALE;
    global.localStorage = storage;
    global.StructuredAiTheme = { get: () => "system", cycle: () => {} };
    global.innerHeight = 900;
    Object.defineProperty(global, "visualViewport", { configurable: true, value: undefined });

    const { fetch, posted } = harness.createFetch(url =>
        url === "/api/chats"
            ? { chats: [] }
            : url === "/api/chats/models"
                ? { groups: GROUPS }
                : { values: [] });
    global.fetch = fetch;

    const { checkModelChoice, strayLabel } = await load("home/chat-models.js");

    await test("a stale bare choice is rewritten to its one provider and saved", async () => {

        const chat = await load("home/chat.js");
        const host = document.createElement("div");
        document.body.append(host);

        await chat.mountChat(host);
        await waitFor(() => store[MODEL_KEY] === `unified/${STALE}`, { label: "the migrated choice in localStorage" });

        const chip = host.querySelector(".chat-model-chip");
        await waitFor(() => chip && chip.getAttribute("title") === `unified/${STALE}`, { label: "the chip showing the migrated choice" });
        assert.strictEqual(chip.textContent.trim(), "tinsel-alpha", "the chip shows the short name");
        assert.ok(!host.querySelector("select"), "no native select in the chat (F1-3)");

        chip.dispatch("click");
        await waitFor(() => document.querySelector(".chat-model-sheet"), { label: "the model sheet" });
        const sheet = document.querySelector(".chat-model-sheet");
        assert.strictEqual(sheet.querySelectorAll(".chat-model-stray").length, 0, "no stray row once migrated");
        const row = [...sheet.querySelectorAll(".s-row")].find(item => item.dataset.value === `unified/${STALE}`);
        assert.ok(row, "the unified group lists it");
        assert.strictEqual(row.getAttribute("aria-current"), "true", "and marks it chosen");

        /* search narrows the rows; Enter picks the first one shown */
        const search = sheet.querySelector(".chat-sheet-search");
        search.value = "openai gpt";
        search.dispatch("input");
        const shown = [...sheet.querySelectorAll(".s-row")].filter(item => !item.hidden).map(item => item.dataset.value);
        assert.deepStrictEqual(shown, ["openai/gpt-4o"]);
        search.dispatch("keydown", { key: "Enter" });
        await waitFor(() => store[MODEL_KEY] === "openai/gpt-4o", { label: "the picked model saved" });
        await waitFor(() => !document.querySelector(".chat-model-sheet"), { label: "the sheet closed" });
        assert.ok(posted.some(request => request.url === "/api/chats/models"));
        chat.unmountChat();
    });

    await test("an ambiguous bare choice is kept but marked, never labelled like a listed option", async () => {

        const check = checkModelChoice("shared-model", GROUPS);
        assert.strictEqual(check.status, "stray");
        assert.strictEqual(check.reason, "ambiguous");
        assert.deepStrictEqual(check.candidates, ["unified/shared-model", "openai/shared-model"]);

        const { openModelSheet } = await load("home/chat-model-sheet.js");
        const sheet = openModelSheet({ model: "shared-model", groups: GROUPS, onPick: () => {}, onRefresh: null, trigger: null });
        await waitFor(() => document.querySelector(".chat-model-sheet"), { label: "the model sheet" });
        const body = document.querySelector(".chat-model-sheet");

        const stray = body.querySelector(".chat-model-stray");
        assert.ok(stray, "the saved value stays visible");
        assert.strictEqual(stray.dataset.value, "shared-model");
        assert.match(stray.textContent, /^⚠ shared-model \(in several providers/);
        const listed = [...body.querySelectorAll(".s-row:not(.chat-model-stray)")].map(item => item.textContent);
        assert.ok(!listed.includes(stray.textContent), "the label differs from every listed row");
        await sheet.close();
    });

    await test("PROV-1: the Home picker never emits a bare value", async () => {

        const { openModelSheet } = await load("home/chat-model-sheet.js");
        const picked = [];
        /* a group without a provider prefix (the old "default" group) offers no row */
        const groups = [...GROUPS, { name: "default", prefix: "", models: ["naked-model"] }];
        const sheet = openModelSheet({ model: "shared-model", groups, onPick: value => picked.push(value), onRefresh: null, trigger: null });
        await waitFor(() => document.querySelector(".chat-model-sheet"), { label: "the model sheet" });
        const body = document.querySelector(".chat-model-sheet");

        const values = [...body.querySelectorAll(".s-row:not(.chat-model-stray)")].map(item => item.dataset.value);
        assert.ok(values.length > 1);
        assert.ok(values.every(value => value === "" || /^(unified|openai)\//.test(value)), `every row is prefix/model or Auto (got ${JSON.stringify(values)})`);
        assert.ok(!values.includes("naked-model"));

        /* the bare saved value is shown but cannot be picked again */
        const stray = body.querySelector(".chat-model-stray");
        assert.ok(stray.classList.contains("is-bare"));
        assert.strictEqual(stray.getAttribute("aria-disabled"), "true");
        stray.dispatch("click");
        const search = body.querySelector(".chat-sheet-search");
        search.value = "shared";
        search.dispatch("input");
        search.dispatch("keydown", { key: "Enter" });
        await waitFor(() => picked.length === 1, { label: "Enter picked a row" });
        assert.deepStrictEqual(picked, ["unified/shared-model"], "Enter skips the bare row and picks the first provider's row");
        await waitFor(() => !document.querySelector(".chat-model-sheet"), { label: "the sheet closed" });
        void sheet;

        assert.strictEqual(checkModelChoice("naked-model", groups).status, "stray", "a prefix-less group never migrates a value");
    });

    await test("PROV-1: the settings picker offers a typed name as provider/name", async () => {

        const { customValues } = await load("app/model-picker.js");

        const grouped = [{ name: "p1", prefix: "p1", models: [] }, { name: "p2", prefix: "p2", models: [] }];
        assert.deepStrictEqual(customValues(grouped, "my-model"), ["p1/my-model", "p2/my-model"], "one qualified offer per provider");
        assert.deepStrictEqual(customValues(grouped, "p2/qwen/qwen-2.5"), ["p2/qwen/qwen-2.5"], "already qualified: kept");
        assert.deepStrictEqual(customValues(grouped, "p2/"), ["p1/p2/", "p2/p2/"], "a prefix with no model is not a ref");
        assert.deepStrictEqual(customValues([{ name: "current", prefix: "", models: ["x"] }], "my-model"), ["my-model"],
            "no PROVIDERS: the operator's own endpoint takes the plain name");
        assert.deepStrictEqual(customValues(grouped, ""), []);
    });

    await test("the other cases: listed, unknown, a provider's unlisted model, a failed group", async () => {

        assert.deepStrictEqual(checkModelChoice("openai/gpt-4o", GROUPS), { value: "openai/gpt-4o", status: "ok" });
        assert.deepStrictEqual(checkModelChoice("", GROUPS), { value: "", status: "ok" });

        const unknown = checkModelChoice("nowhere/model-z", GROUPS);
        assert.strictEqual(unknown.status, "stray");
        assert.strictEqual(strayLabel(unknown), "⚠ nowhere/model-z (not in any provider)");

        const unlisted = checkModelChoice("openai/gpt-retired", GROUPS);
        assert.strictEqual(unlisted.reason, "unlisted", "a known provider prefix is a valid ref and is not rewritten");
        assert.match(strayLabel(unlisted), /not listed by openai/);

        /* a provider whose list failed might own it too: no rewrite */
        const partial = checkModelChoice(STALE, [...GROUPS.slice(0, 1), { name: "down", prefix: "down", models: [] }]);
        assert.strictEqual(partial.status, "stray");
        assert.strictEqual(partial.value, STALE);
    });

    const failed = results.filter(item => !item.ok);
    console.log(`\n${results.length - failed.length}/${results.length} passed`);
    process.exit(failed.length === 0 ? 0 : 1);
}


main();
