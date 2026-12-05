"use strict";

/*
| Plan phase 3 (items 23–25): the Providers section in LLM settings and
| the layer model picker grouped by provider.
|
| Runs inside ui.test.js after settings-and-modals, against the console it
| booted: it scripts GET /api/settings with two named providers, then
| checks Add/Edit/Test/Delete, the secret-only key, the Layers section and
| the grouped picker (including the composer Options sheet), all against
| the reply table — no network.
*/

const assert = require("assert");

const PROVIDERS = [
    { id: "p1", type: "openai", baseUrl: "https://api.openai.com/v1", apiKey: "${secret:PROVIDER_p1}" },
    { id: "p2", type: "anthropic", baseUrl: "https://api.anthropic.com", apiKey: "" },
    /* the Test-error case lives on its own entry: a failed list caches for
    | 10s, and p2's list must stay good for the picker scenarios */
    { id: "p3", type: "openai", baseUrl: "https://api.p3.example/v1", apiKey: "" }
];

const PROVIDER_TYPES = [
    "openai-compatible", "openai", "openai-responses", "anthropic", "gemini",
    "azure-openai", "bedrock", "ollama", "openrouter"
];

function setting(key, group, value, extra = {}) {
    return {
        key,
        group,
        type: extra.type || "string",
        value,
        source: "default",
        description: extra.description || "",
        ...(extra.secret ? { secret: true } : {}),
        ...(extra.values ? { values: extra.values } : {}),
        ...(extra.fixed ? { fixed: true } : {})
    };
}

function settingsList() {
    return [
        setting("PROVIDERS", "endpoint", JSON.stringify(PROVIDERS)),
        setting("AGENT_PROVIDER", "endpoint", "openai-compatible", { type: "enum", values: PROVIDER_TYPES }),
        setting("AGENT_BASE_URL", "endpoint", "http://127.0.0.1:4414/v1"),
        setting("ENDPOINT_MAIN_BASE_URL", "endpoint.main", ""),
        setting("ENDPOINT_MAIN_MODEL", "endpoint.main", "p1/current-model"),
        setting("ENDPOINT_L1_MODEL", "endpoint.l1", ""),
        setting("ENDPOINT_L2_MODEL", "endpoint.l2", ""),
        setting("ENDPOINT_L3_MODEL", "endpoint.l3", ""),
        setting("ENDPOINT_SUMMARY_MODEL", "endpoint.summary", "")
    ];
}


module.exports = async function providersLayers({ test, Modal, console_ }) {

    const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
    const originalSettings = (await (await fetch("/api/settings")).json()).settings;

    console_.reply("GET /api/settings", { settings: settingsList() });
    console_.reply("/api/models", {
        models: ["auto-switch"],
        byRole: { MAIN: ["auto-switch"], L1: ["auto-switch"] },
        errors: {}
    });
    console_.reply("/api/models?provider=p1", { models: ["current-model", "p1-extra"] });
    console_.reply("/api/models?provider=p2", { models: ["p2-model"] });
    console_.reply("PUT /api/secrets/PROVIDER_p1", { secret: { name: "PROVIDER_p1" } });

    /* saving a catalog-config key drops the cached /api/models, so the
    | first open in this scenario loads from the reply above — the default
    | group must show it */
    const controller = await import(require("url").pathToFileURL(
        require("path").join(__dirname, "..", "..", "..", "web", "public", "app", "settings-controller.js")
    ).href);
    const baseUrl = (await (await fetch("/api/settings")).json()).settings
        .find(item => item.key === "AGENT_BASE_URL");
    await controller.saveSetting(baseUrl, { value: String(baseUrl.value ?? "") });

    const openLlm = async () => {
        document.getElementById("llmSettingsButton").dispatch("click");
        await sleep(10);
        return [...document.body.children]
            .filter(child => child.classList.contains("modal-backdrop"))[0]
            .children[0];
    };

    const closeTop = async () => {
        Modal.closeTop("test");
        await sleep(10);
    };

    /* a failed assertion must not leave a dialog up for the next scenario */
    const closeAll = async () => {
        for (let i = 0; i < 8 && document.querySelector(".modal-backdrop"); i++) {
            Modal.closeTop("test");
            await sleep(5);
        }
    };

    const button = (root, text) =>
        [...root.querySelectorAll("button")].find(item => item.textContent.trim() === text);

    const providerPosts = () =>
        console_.posted.filter(item => item.url === "/api/settings" && item.body && item.body.key === "PROVIDERS");

    await test("the Providers section lists each entry; a key is only set / not set", async () => {
        try {
        const dialog = await openLlm();

        const section = dialog.querySelector(".providers-section");
        assert.ok(section, "the Providers section is in LLM settings");

        const entries = [...dialog.querySelectorAll(".provider-entry")];
        assert.deepEqual(entries.map(row => row.dataset.provider), ["p1", "p2", "p3"]);
        assert.match(entries[0].querySelector(".setting-key").textContent, /api\.openai\.com/);
        assert.match(entries[0].querySelector(".setting-title .src").textContent, /openai/);
        assert.match(entries[0].querySelector(".hint").textContent, /set \(PROVIDER_p1\)/);
        assert.match(entries[1].querySelector(".hint").textContent, /not set/);
        assert.equal(section.querySelector("input"), null, "a stored key is never a field holding it");
        } finally {
            await closeAll();
        }
    });

    await test("Edit types the key once: it goes to the secret store, the setting keeps the reference", async () => {
        try {
        const dialog = await openLlm();

        button(dialog.querySelector('[data-provider="p1"]'), "Edit").dispatch("click");
        await sleep(10);

        const modal = document.querySelector(".modal.provider-modal");
        assert.ok(modal, "the Edit dialog opens");

        const inputs = [...modal.querySelectorAll("input")];
        assert.equal(inputs[0].disabled, true, "the id cannot change while layers reference it");

        const keyInput = modal.querySelector('input[type="password"]');
        assert.equal(keyInput.value, "", "the stored key never comes back into the field");
        assert.equal(keyInput.placeholder, "Key set — enter a replacement");
        assert.match(modal.textContent, /key set \(PROVIDER_p1\)/);

        keyInput.value = "sk-typed-once";
        keyInput.dispatch("input");
        button(modal, "Save").dispatch("click");
        await sleep(20);

        const put = console_.posted.find(item => item.url === "/api/secrets/PROVIDER_p1" && item.method === "PUT");
        assert.ok(put, "the raw key went to the secret store");
        assert.equal(put.body.value, "sk-typed-once");

        const saved = providerPosts().at(-1);
        assert.ok(saved, "PROVIDERS was saved");
        assert.ok(String(saved.body.value).includes("${secret:PROVIDER_p1}"), "the setting keeps only the reference");
        assert.ok(!String(saved.body.value).includes("sk-typed-once"), "the raw key never reaches the setting");
        } finally {
            await closeAll();
        }
    });

    await test("Test asks the provider's model list: a count, or the error", async () => {
        try {
        console_.reply("/api/models?provider=p3", { __status: 404, body: { error: "unknown provider \"p3\"" } });

        const dialog = await openLlm();

        button(dialog.querySelector('[data-provider="p1"]'), "Test").dispatch("click");
        await sleep(20);
        assert.match(dialog.querySelector('[data-provider="p1"] .hint').textContent, /2 models/);

        button(dialog.querySelector('[data-provider="p3"]'), "Test").dispatch("click");
        await sleep(20);
        assert.match(dialog.querySelector('[data-provider="p3"] .hint').textContent, /unknown provider "p3"/);
        } finally {
            await closeAll();
        }
    });

    await test("Delete is refused while a layer points at the provider, naming the layers", async () => {
        try {
        const dialog = await openLlm();
        const before = providerPosts().length;

        button(dialog.querySelector('[data-provider="p1"]'), "Delete").dispatch("click");
        await sleep(10);
        assert.equal(document.querySelector(".modal.confirm-modal"), null, "no confirmation while in use");
        assert.match(dialog.querySelector(".providers-section").textContent, /p1 is used by Main/);
        assert.equal(providerPosts().length, before, "nothing was saved");

        button(dialog.querySelector('[data-provider="p2"]'), "Delete").dispatch("click");
        await sleep(10);

        const confirm = document.querySelector(".modal.confirm-modal");
        assert.ok(confirm, "an unused provider asks first");
        button(confirm, "Delete").dispatch("click");
        await sleep(20);

        const saved = providerPosts().at(-1);
        assert.ok(saved, "PROVIDERS was saved without p2");
        assert.deepEqual(JSON.parse(saved.body.value).map(entry => entry.id), ["p1", "p3"]);
        } finally {
            await closeAll();
        }
    });

    await test("the Layers section groups models under the provider and saves id/model", async () => {
        try {
        const dialog = await openLlm();

        const layers = dialog.querySelector(".layers-section");
        assert.ok(layers, "the Layers section is there");

        const rows = [...layers.querySelectorAll(".setting")];
        assert.deepEqual(rows.map(row => row.dataset.key), [
            "ENDPOINT_MAIN_MODEL", "ENDPOINT_L1_MODEL", "ENDPOINT_L2_MODEL",
            "ENDPOINT_L3_MODEL", "ENDPOINT_SUMMARY_MODEL"
        ]);
        assert.equal(rows[0].querySelector(".model-picker-value").textContent, "p1/current-model");

        rows[0].querySelector(".model-picker-trigger").dispatch("click");
        await sleep(30);

        const picker = document.querySelector(".modal.model-picker-modal");
        assert.ok(picker, "the picker opens");

        const groupNames = () =>
            [...picker.querySelectorAll(".model-picker-group-name")].map(item => item.textContent);

        for (let i = 0; i < 50 && groupNames().length < 4; i++) await sleep(10);
        assert.deepEqual(groupNames(), ["default", "p1", "p2", "p3"], "default first, then one group per provider");

        /* the default group carries the role's catalog, not an empty shell */
        const groupItems = name => {
            const children = [...picker.querySelectorAll(".model-picker-list > li")];
            const start = children.findIndex(li => li.querySelector(".model-picker-group-name")?.textContent === name);
            const items = [];
            for (let i = start + 1; i < children.length && !children[i].classList.contains("model-picker-group"); i++) {
                const option = children[i].querySelector(".model-option");
                if (option) items.push(option.textContent.trim());
            }
            return items;
        };

        for (let i = 0; i < 50 && !groupItems("default").length; i++) await sleep(10);
        assert.deepEqual(groupItems("default"), ["auto-switch"], `the default group holds the role's catalog (got: ${JSON.stringify(groupItems("default"))})`);

        const search = picker.querySelector(".model-picker-search");
        search.value = "p2";
        search.dispatch("input");

        /* the provider list settles, touch("settings") redraws, the group returns with its models */
        for (let i = 0; i < 100 && !groupNames().includes("p2"); i++) await sleep(10);
        assert.deepEqual(groupNames(), ["p2"], `the search matches the provider name too (got: ${JSON.stringify(groupNames())})`);
        assert.deepEqual(
            [...picker.querySelectorAll(".model-option:not(.model-option-custom)")]
                .map(item => item.textContent.trim()),
            ["p2-model"]
        );

        [...picker.querySelectorAll(".model-option")]
            .find(item => item.textContent.trim() === "p2-model")
            .dispatch("click");
        await sleep(20);

        assert.equal(document.querySelector(".modal.model-picker-modal"), null, "choosing closes the picker");

        const saved = console_.posted
            .filter(item => item.url === "/api/settings" && item.body && item.body.key === "ENDPOINT_MAIN_MODEL")
            .at(-1);
        assert.equal(saved.body.value, "p2/p2-model", "the value written back is id/model");
        } finally {
            await closeAll();
        }
    });

    await test("the composer's Options sheet opens the same grouped picker for the Main model", async () => {
        try {
        document.getElementById("composerOptionsToggle").dispatch("click");
        await sleep(30);

        const sheet = document.querySelector(".modal.options-sheet");
        assert.ok(sheet, "the Options sheet opens");

        const row = sheet.querySelector('.setting[data-key="ENDPOINT_MAIN_MODEL"]');
        assert.ok(row, "the Main model row is a quick setting");
        assert.match(row.textContent, /Main model/);

        row.querySelector(".model-picker-trigger").dispatch("click");
        await sleep(30);

        const picker = document.querySelector(".modal.model-picker-modal");
        assert.ok(picker, "the picker opens from the sheet");

        const names = [...picker.querySelectorAll(".model-picker-group-name")].map(item => item.textContent);
        assert.ok(names.includes("default") && names.includes("p1") && names.includes("p2"),
            `grouped under the provider names, got: ${names.join(", ")}`);

        /* the current value stays visible in its own group */
        assert.ok(picker.querySelector('[aria-selected="true"]'), "the value in effect is marked");

        /* choosing there saves id/model, so the next run uses that provider */
        for (let i = 0; i < 50 && !picker.querySelector(".model-option"); i++) await sleep(10);

        const option = [...picker.querySelectorAll(".model-option")]
            .find(item => item.textContent.trim() === "p1-extra");
        assert.ok(option, "the provider's models are listed");
        option.dispatch("click");
        await sleep(20);

        const saved = console_.posted
            .filter(item => item.url === "/api/settings" && item.body && item.body.key === "ENDPOINT_MAIN_MODEL")
            .at(-1);
        assert.equal(saved.body.value, "p1/p1-extra");
        } finally {
            await closeAll();
        }
    });

    await test("LLM settings reads as Provider, Layers, Global config and five agent configs", async () => {
        try {
            console_.reply("GET /api/settings", {
                settings: [
                    ...settingsList(),
                    setting("AGENT_MODEL", "endpoint", "auto-switch"),
                    setting("ENDPOINT_MAIN_TEMPERATURE", "endpoint.main", "0.2"),
                    setting("ENDPOINT_L1_CONTEXT_TOKENS", "endpoint.l1", "8000"),
                    /* fixed at startup: a restart-only setting is drawn nowhere */
                    setting("AGENT_SCHEMA", "endpoint", "compact", { fixed: true }),
                    setting("TRUSTED_PROXIES", "console", "127.0.0.1", { fixed: true })
                ]
            });

            const dialog = await openLlm();

            const headings = [...dialog.querySelectorAll("h3")].map(item => item.textContent);
            assert.deepEqual(headings, [
                "providers", "layers", "global config",
                "main agent config", "l1 agent config", "l2 agent config",
                "l3 agent config", "summary agent config"
            ], "the eight sections, in order");

            /* provider identity and credentials come from PROVIDERS only */
            for (const key of [
                "AGENT_PROVIDER", "AGENT_BASE_URL", "AGENT_API_KEY",
                "ENDPOINT_MAIN_BASE_URL", "ENDPOINT_MAIN_API_KEY",
                "ENDPOINT_L1_BASE_URL", "ENDPOINT_L1_API_KEY"
            ]) {
                assert.equal(dialog.querySelector(`.setting[data-key="${key}"]`), null, `${key} is not drawn`);
            }

            /* a restart-only setting is not drawn either */
            assert.equal(dialog.querySelector('.setting[data-key="AGENT_SCHEMA"]'), null, "fixed settings stay out");
            assert.equal(dialog.querySelector('.setting[data-key="TRUSTED_PROXIES"]'), null, "fixed settings stay out of Settings too");

            /* the shared value and a layer's own override are drawn, with
               the note that the layer's value wins for that layer */
            assert.ok(dialog.querySelector('.setting[data-key="AGENT_MODEL"]'), "the global config holds the shared model");
            const main = dialog.querySelector('.config-section [data-key="ENDPOINT_MAIN_TEMPERATURE"]');
            assert.ok(main, "Main config holds the layer's own temperature");
            assert.match(main.closest(".config-section").textContent, /overrides the global config/);
            assert.ok(dialog.querySelector('.config-section [data-key="ENDPOINT_L1_CONTEXT_TOKENS"]'), "L1 config holds the layer's own context tokens");

            /* the general Settings modal drops the same restart-only row */
            document.getElementById("settingsButton").dispatch("click");
            await sleep(10);
            const general = [...document.body.children]
                .filter(child => child.classList.contains("modal-backdrop")).at(-1)
                .children[0];
            assert.equal(general.querySelector('.setting[data-key="TRUSTED_PROXIES"]'), null, "Settings hides it too");
            } finally {
            await closeAll();
        }
    });

    await test("the Global config's Agent model offers every role's catalog, not only Main's", async () => {
        try {
            /* a catalog where each role lists its own models */
            console_.reply("GET /api/settings", {
                settings: [
                    ...settingsList(),
                    setting("AGENT_MODEL", "endpoint", "auto-switch")
                ]
            });
            console_.reply("/api/models", {
                models: ["main-a"],
                byRole: {
                    MAIN: ["main-a"], L1: ["l1-b"], L2: ["l2-c"],
                    L3: ["l3-d"], SUMMARY: ["sum-e"]
                },
                errors: {}
            });

            /* saving a catalog-config key drops the cached /api/models, so
               the open below loads this reply */
            const agentModel = (await (await fetch("/api/settings")).json()).settings
                .find(item => item.key === "AGENT_MODEL");
            await controller.saveSetting(agentModel, { value: String(agentModel.value ?? "") });

            const dialog = await openLlm();
            const row = dialog.querySelector('.setting[data-key="AGENT_MODEL"]');
            assert.ok(row, "the global config holds the shared model");

            row.querySelector(".model-picker-trigger").dispatch("click");
            await sleep(30);

            const picker = document.querySelector(".modal.model-picker-modal");
            assert.ok(picker, "the Agent model picker opens");

            const names = () =>
                [...picker.querySelectorAll(".model-option:not(.model-option-custom)")]
                    .map(item => item.textContent.trim());
            for (let i = 0; i < 50 && names().length < 6; i++) await sleep(10);

            assert.deepEqual(
                names(),
                ["auto-switch", "main-a", "l1-b", "l2-c", "l3-d", "sum-e"],
                "the current value first, then the union of main, l1, l2, l3 and summary — the layers' models are offered too"
            );
        } finally {
            await closeAll();
        }
    });

    /* leave the replies the later scenarios found */
    console_.reply("GET /api/settings", { settings: originalSettings });
};
