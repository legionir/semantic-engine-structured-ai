"use strict";

/*
|--------------------------------------------------------------------------
| Settings hub (G6-1 / UI-6.1)
|--------------------------------------------------------------------------
|
| web/public/app/settings-hub.js drawn through SettingsBody in happy-dom:
| a group chip narrows the modal to its groups and a second tap shows all
| again; Basic shows the everyday runtime settings only; the search box
| hides the hub sections it does not match; the default model accepts a
| provider-qualified `id/model` only (no bare name, no "default/", no
| unknown provider) and warns about a stored bare one; Delete local data
| asks first, then removes this app's keys only, from both storages.
|--------------------------------------------------------------------------
*/

const path = require("path");
const assert = require("assert");
const { pathToFileURL } = require("url");
const harness = require("./harness");

const browser = harness.createWindow();
harness.installGlobals(browser);

const app = name => import(pathToFileURL(path.join(harness.PUBLIC_DIR, "app", name)).href);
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

/* a Storage with key()/length, as the browser's */
function storage(entries) {
    const map = new Map(Object.entries(entries));
    return {
        get length() { return map.size; },
        key: index => [...map.keys()][index] ?? null,
        getItem: key => map.has(key) ? map.get(key) : null,
        setItem: (key, value) => { map.set(key, String(value)); },
        removeItem: key => { map.delete(key); },
        keys: () => [...map.keys()].sort()
    };
}

const PROVIDERS = { key: "PROVIDERS", group: "endpoint", value: JSON.stringify([{ id: "p-open", baseUrl: "http://x/v1" }]) };

const LIST = [
    { key: "MAX_RUN_MS", group: "budget", type: "number", value: 1000, source: "default", description: "Run budget" },
    { key: "AGENT_APPROVAL", group: "policy", type: "enum", values: ["auto", "prompt", "deny"], value: "auto", source: "default", description: "Approval" },
    { key: "MEMORY_LIMIT", group: "memory", type: "number", value: 5, source: "default", description: "Memory entries" },
    { key: "MCP_TIMEOUT_MS", group: "mcp", type: "number", value: 5, source: "default", description: "MCP timeout" }
];


async function main() {

    console.log("settings hub");

    const { html, render } = await app("dom.js");
    const { SettingsBody } = await app("settings-body.js");
    const hub = (await app("settings-hub.js")).hubModule();

    global.window.StructuredAiAppearance = { get: () => ({ textScale: 100, motion: "system", haptics: true }), set() {} };
    global.window.StructuredAiTheme = { get: () => "dark", set() {} };

    const draw = (ui, extra = {}) => {
        const root = document.createElement("div");
        document.body.append(root);
        render(html`<${SettingsBody}
            list=${LIST}
            ui=${ui}
            status=${new Map()}
            catalog=${null}
            policy=${{ autoContinue: false, onAutoContinue() {} }}
            hub=${hub}
            defaultModel=${extra.defaultModel || { key: "ENDPOINT_MAIN_MODEL", value: "p-open/gpt" }}
            providersSetting=${PROVIDERS}
            onFilter=${() => {}} onSave=${() => {}} onReset=${() => {}} onClear=${() => {}} onModels=${() => {}}
            onChangedOnly=${() => {}} onUndo=${() => {}} onAppearance=${() => {}}
            onHub=${extra.onHub || (() => {})} onLevel=${extra.onLevel || (() => {})}
            onDefaultModel=${() => {}} onTheme=${() => {}} onDeleteLocal=${() => {}}
        />`, root);
        return root;
    };
    const newUi = patch => ({ filter: "", initial: "", changedOnly: false, seen: new Map(), undo: [], hub: "", level: "advanced", ...patch });
    const visibleKeys = root => [...root.querySelectorAll(".setting[data-key]")]
        .filter(row => !row.hidden && !row.closest(".group[hidden]")).map(row => row.dataset.key);

    await test("the filter stays first and the policy row second (modal contract)", () => {
        const root = draw(newUi());
        assert.ok(root.children[0].classList.contains("filter"));
        assert.ok(root.children[1].classList.contains("runtime-policy-settings"));
        assert.ok(root.children[2].classList.contains("settings-hub-bar"), "the hub bar follows");
    });

    await test("a group chip narrows to its groups; tapping it again shows everything", () => {
        let picked = null;
        const root = draw(newUi(), { onHub: id => { picked = id; } });
        const chips = [...root.querySelectorAll(".settings-hub-chip")].map(chip => chip.dataset.hub);
        assert.deepEqual(chips, ["runtime", "context", "agents", "tools", "project", "models", "appearance", "data"]);
        root.querySelector('.settings-hub-chip[data-hub="runtime"]').click();
        assert.equal(picked, "runtime");
        document.body.innerHTML = "";

        const runtime = draw(newUi({ hub: "runtime" }));
        assert.deepEqual(visibleKeys(runtime).filter(key => key !== "UNTIL_DONE"), ["MAX_RUN_MS", "AGENT_APPROVAL"]);
        assert.ok(runtime.querySelector(".settings-local-data") === null, "the Data section is another chip's");
        runtime.querySelector('.settings-hub-chip[data-hub="runtime"]').click();
        document.body.innerHTML = "";

        const data = draw(newUi({ hub: "data" }));
        assert.deepEqual(visibleKeys(data), ["DELETE_LOCAL_DATA"]);
    });

    await test("Basic shows the everyday runtime settings only; Advanced shows all", () => {
        const basic = draw(newUi({ level: "basic" }));
        assert.ok(!visibleKeys(basic).includes("MEMORY_LIMIT") && !visibleKeys(basic).includes("MCP_TIMEOUT_MS"));
        assert.ok(visibleKeys(basic).includes("MAX_RUN_MS") && visibleKeys(basic).includes("AGENT_APPROVAL"));
        document.body.innerHTML = "";
        const advanced = draw(newUi());
        for (const key of ["MAX_RUN_MS", "AGENT_APPROVAL", "MEMORY_LIMIT", "MCP_TIMEOUT_MS", "DEFAULT_MODEL", "THEME", "DELETE_LOCAL_DATA"]) {
            assert.ok(visibleKeys(advanced).includes(key), `${key} is shown in Advanced`);
        }
    });

    await test("the search box filters rows and the hub sections alike", () => {
        const root = draw(newUi({ filter: "memory" }));
        assert.deepEqual(visibleKeys(root), ["MEMORY_LIMIT"]);
        document.body.innerHTML = "";
        const theme = draw(newUi({ filter: "theme" }));
        assert.ok(visibleKeys(theme).includes("THEME"), "the Theme row matches");
        for (const key of ["MAX_RUN_MS", "MEMORY_LIMIT", "DEFAULT_MODEL", "DELETE_LOCAL_DATA"]) assert.ok(!visibleKeys(theme).includes(key), `${key} is hidden`);
        document.body.innerHTML = "";
        const data = draw(newUi({ filter: "delete" }));
        assert.deepEqual(visibleKeys(data), ["DELETE_LOCAL_DATA"]);
    });

    await test("the default model stores provider/model only (no bare name, no default/, no unknown provider)", () => {
        assert.match(hub.qualifiedRefProblem("gpt-4o", PROVIDERS), /names no provider/);
        assert.match(hub.qualifiedRefProblem("default/gpt-4o", PROVIDERS), /no “default” provider/);
        assert.match(hub.qualifiedRefProblem("p-other/gpt", PROVIDERS), /No provider named “p-other”/);
        assert.match(hub.qualifiedRefProblem("p-open/", PROVIDERS), /names no provider/);
        assert.match(hub.qualifiedRefProblem("", PROVIDERS), /Pick a model/);
        assert.equal(hub.qualifiedRefProblem("p-open/gpt-4o", PROVIDERS), null);
        const root = draw(newUi(), { defaultModel: { key: "ENDPOINT_MAIN_MODEL", value: "gpt-4o" } });
        const row = root.querySelector('[data-key="DEFAULT_MODEL"]');
        assert.ok(row.classList.contains("rejected"), "a stored bare name is flagged");
        assert.match(row.querySelector(".hint").textContent, /names no provider/);
    });

    await test("Delete local data asks first, then removes this app's keys only, and reloads", async () => {
        const local = storage({ "structured-ai-theme": "light", "structured-ai.taskDraft": "x", "structured-ai.home.chat.model": "p/m", "other-app": "keep" });
        const session = storage({ "structured-ai.tab": "1", "unrelated": "keep" });
        Object.defineProperty(global, "localStorage", { configurable: true, writable: true, value: local });
        Object.defineProperty(global, "sessionStorage", { configurable: true, writable: true, value: session });
        let reloads = 0;
        let asked = 0;

        assert.equal(await hub.deleteLocalData({ ask: async () => { asked += 1; return false; }, reload: () => { reloads += 1; } }), null);
        assert.equal(local.length, 4, "a No keeps everything");

        const removed = await hub.deleteLocalData({ ask: async (message, options) => {
            asked += 1;
            assert.equal(options.confirmLabel, "Delete");
            return true;
        }, reload: () => { reloads += 1; } });
        assert.equal(removed, 4);
        assert.deepEqual(local.keys(), ["other-app"]);
        assert.deepEqual(session.keys(), ["unrelated"]);
        assert.equal(reloads, 1, "the page reloads once, after the keys are gone");
        assert.equal(asked, 2);
    });

    await test("the level is kept in this browser", () => {
        const local = storage({});
        Object.defineProperty(global, "localStorage", { configurable: true, writable: true, value: local });
        assert.equal(hub.readLevel(), "advanced");
        hub.writeLevel("basic");
        assert.equal(hub.readLevel(), "basic");
        assert.equal(local.getItem("structured-ai.settings.level"), "basic", "under the app prefix, so Delete local data resets it");
    });

    const failed = results.filter(item => !item.ok);
    console.log(`\n${results.length - failed.length}/${results.length} passed`);
    process.exit(failed.length === 0 ? 0 : 1);
}

main().catch(error => {
    console.error(error);
    process.exit(1);
});
