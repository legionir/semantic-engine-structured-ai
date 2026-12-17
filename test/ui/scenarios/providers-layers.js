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


const { waitFor } = require("../../helpers/wait-for");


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
    /* G6-2: the agents each layer runs, as GET /api/agents reports them */
    console_.reply("/api/agents", {
        internal: [{ name: "main_agent", layer: "MAIN" }, { name: "coder", layer: "L1" }],
        project: [{ name: "reviewer", layer: "L1" }],
        personas: [{ id: "critic", name: "critic", layer: "L2" }]
    });
    console_.reply("GET /api/settings/providers/p1", { provider: PROVIDERS[0], revision: "p1-before" });
    console_.reply("PATCH /api/settings/providers/p1", { provider: PROVIDERS[0], revision: "p1-after", setting: settingsList()[0] });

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

    await test("Edit sends the revision and credential in one provider-scoped request", async () => {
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

        const before = console_.posted.length;
        inputs[1].value = "https://new.provider.example/v1";
        inputs[1].dispatch("input");
        button(modal, "Save").dispatch("click");
        assert.match(modal.querySelector(".provider-form-error").textContent, /clearing the old key or entering a replacement/);
        assert.equal(console_.posted.length, before, "changing the destination without a credential decision cannot send");

        const replacement = modal.querySelector('input[type="password"]');
        replacement.value = "fixture-replacement";
        replacement.dispatch("input");
        console_.reply("PATCH /api/settings/providers/p1", { provider: { ...PROVIDERS[0], baseUrl: "https://new.provider.example/v1" }, revision: "p1-after", setting: settingsList()[0] });
        button(modal, "Save").dispatch("click");
        await waitFor(() => !document.querySelector(".provider-modal"), { label: "confirmed provider change" });

        const writes = console_.posted.slice(before).filter(item => item.method !== "GET");
        assert.deepEqual(writes, [{ method: "PATCH", url: "/api/settings/providers/p1", body: { revision: "p1-before", type: "openai", baseUrl: "https://new.provider.example/v1", apiKey: "fixture-replacement" } }]);
        assert.ok(!JSON.stringify(settingsList()).includes("fixture-replacement"));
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
        assert.match(dialog.querySelector('[data-provider="p1"] .hint').textContent, /2 models · \d+ ms/, "the round trip shows (G6-2)");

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

        console_.reply("GET /api/settings/providers/p2", { provider: PROVIDERS[1], revision: "p2-current" });
        console_.reply("DELETE /api/settings/providers/p2", { provider: null, revision: null, setting: setting("PROVIDERS", "endpoint", JSON.stringify([PROVIDERS[0], PROVIDERS[2]])) });
        button(dialog.querySelector('[data-provider="p2"]'), "Delete").dispatch("click");
        await sleep(10);

        const confirm = document.querySelector(".modal.confirm-modal");
        assert.ok(confirm, "an unused provider asks first");
        button(confirm, "Delete").dispatch("click");
        await sleep(20);

        const saved = console_.posted.find(item => item.url === "/api/settings/providers/p2" && item.method === "DELETE");
        assert.deepEqual(saved?.body, { revision: "p2-current" });
        assert.equal(providerPosts().length, before, "delete does not rewrite PROVIDERS from a stale copy");
        assert.equal(dialog.querySelector('[data-provider="p2"]'), null);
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

        /* G6-2: each layer names the agents on it, or warns that none is mapped */
        await waitFor(() => layers.querySelector(".layer-agents"), { label: "the layer agents" });
        const agentsOf = role => layers.querySelector(`.layer-agents[data-role="${role}"]`);
        assert.deepEqual([...agentsOf("MAIN").querySelectorAll(".layer-agent")].map(node => node.textContent), ["main_agent"]);
        assert.deepEqual([...agentsOf("L1").querySelectorAll(".layer-agent")].map(node => node.textContent), ["coder", "reviewer"]);
        assert.deepEqual([...agentsOf("L2").querySelectorAll(".layer-agent")].map(node => node.textContent), ["critic"]);
        assert.ok(agentsOf("L3").classList.contains("is-empty"));
        assert.match(agentsOf("L3").textContent, /No agent mapped/);
        assert.match(agentsOf("SUMMARY").textContent, /summariser/);

        rows[0].querySelector(".model-picker-trigger").dispatch("click");
        await sleep(30);

        const picker = document.querySelector(".modal.model-picker-modal");
        assert.ok(picker, "the picker opens");

        const groupNames = () =>
            [...picker.querySelectorAll(".model-picker-group-name")].map(item => item.textContent);

        for (let i = 0; i < 50 && groupNames().length < 3; i++) await sleep(10);
        assert.deepEqual(groupNames(), ["p1", "p2", "p3"], "one group per provider; there is no default endpoint");

        /* G6-2: the last Test's round trip sits beside its provider's name */
        const latency = [...picker.querySelectorAll(".model-picker-group")]
            .find(group => group.querySelector(".model-picker-group-name").textContent === "p1")
            .querySelector(".model-picker-group-latency");
        assert.ok(latency, "p1 was tested earlier in this scenario");
        assert.match(latency.textContent, /last test \d+ ms/);

        /* the current value stays visible in its provider's group */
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

        for (let i = 0; i < 50 && !groupItems("p1").length; i++) await sleep(10);
        assert.deepEqual(groupItems("p1"), ["current-model", "p1-extra"], `the p1 group holds the provider's catalog (got: ${JSON.stringify(groupItems("p1"))})`);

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

    await test("the composer's Options sheet lists the models in effect and opens the same grouped picker per role", async () => {
        try {
        console_.reply("/api/models/effective", {
            roles: [
                { role: "MAIN", model: "current-model", model_ref: "p1/current-model", model_source: "layer", provider: "p1" },
                { role: "L1", model: "current-model", model_ref: "p1/current-model", model_source: "inherited:MAIN", provider: "p1" },
                { role: "L2", model: "current-model", model_ref: "p1/current-model", model_source: "inherited:MAIN", provider: "p1" },
                { role: "L3", model: "current-model", model_ref: "p1/current-model", model_source: "inherited:MAIN", provider: "p1" },
                { role: "SUMMARY", model: "", model_ref: "zz/x", model_source: "layer", provider: "zz", error: { code: "unknown_provider", message: "unknown provider id \"zz\"" } }
            ]
        });
        document.getElementById("composerOptionsToggle").dispatch("click");
        await waitFor(() => document.querySelector('.modal.options-sheet .effective-model[data-role="MAIN"]'));

        const sheet = document.querySelector(".modal.options-sheet");
        assert.ok(sheet, "the Options sheet opens");
        assert.equal(sheet.querySelector('.setting[data-key="ENDPOINT_MAIN_MODEL"]'), null, "no separate Main model row");

        const rows = [...sheet.querySelectorAll(".effective-model")];
        assert.deepEqual(rows.map(item => item.dataset.role), ["MAIN", "L1", "L2", "L3", "SUMMARY"], "one line per role");
        assert.match(rows[1].textContent, /inherited from Main/, "the source is shown");
        assert.match(rows[1].textContent, /p1/, "and the provider");
        assert.ok(rows[4].classList.contains("is-error"), "a role that cannot resolve is marked");
        assert.match(rows[4].textContent, /unknown_provider/);

        const row = rows[0];
        assert.match(row.textContent, /Main/);

        row.querySelector(".model-picker-trigger").dispatch("click");
        await sleep(30);

        const picker = document.querySelector(".modal.model-picker-modal");
        assert.ok(picker, "the picker opens from the sheet");

        const names = [...picker.querySelectorAll(".model-picker-group-name")].map(item => item.textContent);
        assert.ok(names.includes("p1") && names.includes("p2"),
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
                    setting("ENDPOINT_MAIN_TEMPERATURE", "endpoint.main", "0.2"),
                    setting("ENDPOINT_L1_CONTEXT_TOKENS", "endpoint.l1", "8000"),
                    /* fixed at startup: a restart-only setting is drawn nowhere */
                    setting("AGENT_SCHEMA", "endpoint", "compact", { fixed: true }),
                    setting("TRUSTED_PROXIES", "console", "127.0.0.1", { fixed: true })
                ]
            });
            console_.reply("/api/models", {
                models: ["main-a"],
                byRole: { MAIN: ["main-a"], L1: ["l1-b"], L2: ["l2-c"], L3: ["l3-d"], SUMMARY: ["sum-e"] },
                errors: {},
                roles: [
                    { role: "MAIN", model: "p1/current-model", model_source: "layer" },
                    { role: "L1", model: "", model_source: "" },
                    { role: "L2", model: "", model_source: "" },
                    { role: "L3", model: "", model_source: "" },
                    { role: "SUMMARY", model: "", model_source: "" }
                ]
            });

            const dialog = await openLlm();

            const headings = [...dialog.querySelectorAll("h3")].map(item => item.textContent);
            assert.deepEqual(headings, [
                "providers", "layers", "models in effect", "global config",
                "main agent config", "l1 agent config", "l2 agent config",
                "l3 agent config", "summary agent config"
            ], "the nine sections, in order");

            /* what each role actually runs on: the configured layer, and a
               warning row for the empty ones — no phantom default */
            const effective = [...dialog.querySelectorAll(".effective-model")];
            assert.equal(effective.length, 5, "one row per role");
            assert.match(effective[0].textContent, /p1\/current-model/);
            assert.match(effective[0].textContent, /layer/);
            assert.ok(effective[1].classList.contains("is-unset"), "an empty layer is marked");
            assert.match(effective[1].textContent, /not set/);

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

            /* AGENT_MODEL is gone: layers are the only model settings */
            assert.equal(dialog.querySelector('.setting[data-key="AGENT_MODEL"]'), null, "no default-model row is drawn");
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

    /* the reported "I can't delete the selected model": the Options
       sheet's Clear did nothing (a no-op handler). It now saves the layer
       as empty — empty = inherit — and the picker can force a refresh */
    await test("Options sheet: Clear empties a layer (inherit Main), Refresh refetches, unknown prefixes get a badge", async () => {
        try {
            const withValues = settingsList().map(item =>
                item.key === "ENDPOINT_SUMMARY_MODEL" ? { ...item, value: "p1/sum-model", source: "override" }
                    : item.key === "ENDPOINT_L2_MODEL" ? { ...item, value: "zz/bad-model", source: "override" }
                        : item);
            console_.reply("GET /api/settings", { settings: withValues });
            console_.reply("/api/models/effective", {
                roles: [
                    { role: "MAIN", model: "current-model", model_ref: "p1/current-model", model_source: "layer", provider: "p1" },
                    { role: "SUMMARY", model: "sum-model", model_ref: "p1/sum-model", model_source: "layer", provider: "p1" }
                ]
            });
            const fetchedAt = new Date().toISOString();
            const catalog = {
                models: ["current-model"],
                byRole: { MAIN: ["current-model"], SUMMARY: ["sum-model"] },
                errors: {},
                fetched_at: { MAIN: fetchedAt, SUMMARY: fetchedAt }
            };
            console_.reply("/api/models", catalog);
            console_.reply("/api/models?refresh=1", catalog);

            document.getElementById("composerOptionsToggle").dispatch("click");
            await waitFor(() => document.querySelector('.modal.options-sheet .effective-model[data-role="SUMMARY"] .model-picker-trigger'), { label: "the Summary line" });

            document.querySelector('.modal.options-sheet .effective-model[data-role="SUMMARY"] .model-picker-trigger').dispatch("click");
            await waitFor(() => document.querySelector(".modal.model-picker-modal"), { label: "the picker" });
            const picker = document.querySelector(".modal.model-picker-modal");

            const refresh = picker.querySelector(".model-picker-refresh");
            assert.ok(refresh, "the picker offers Refresh");
            const before = console_.posted.length;
            refresh.dispatch("click");
            await waitFor(() => console_.posted.slice(before).some(item => item.url === "/api/models?refresh=1"), { label: "a forced catalog fetch" });

            const clear = picker.querySelector(".model-picker-clear");
            assert.equal(clear.textContent.trim(), "Clear — inherit Main's model", "a layer's Clear says it inherits");
            clear.dispatch("click");
            await waitFor(() => console_.posted.some(item => item.url === "/api/settings" && item.body?.key === "ENDPOINT_SUMMARY_MODEL"), { label: "the Clear save" });
            const saved = console_.posted.filter(item => item.url === "/api/settings" && item.body?.key === "ENDPOINT_SUMMARY_MODEL").at(-1);
            assert.equal(saved.body.value, "", "Clear saves the layer as empty (not a no-op, not a reset)");
            assert.equal(saved.body.reset, undefined);

            await closeAll();

            /* LLM settings: a layer value whose provider prefix is unknown carries a badge */
            const dialog = await openLlm();
            await waitFor(() => dialog.querySelector('.setting[data-key="ENDPOINT_L2_MODEL"]'), { label: "the L2 row" });
            const badge = dialog.querySelector('.setting[data-key="ENDPOINT_L2_MODEL"] .unknown-provider-badge');
            assert.ok(badge, "the unknown prefix is flagged");
            assert.match(badge.textContent, /zz/);
            assert.equal(dialog.querySelector('.setting[data-key="ENDPOINT_SUMMARY_MODEL"] .unknown-provider-badge'), null, "a known provider has no badge");
        } finally {
            console_.reply("GET /api/settings", { settings: settingsList() });
            await closeAll();
        }
    });

    /* the empty-PROVIDERS picker: only the current value, still clearable */
    await test("with no providers a layer's picker shows only its current value, and Clear empties it", async () => {
        try {
            console_.reply("GET /api/settings", {
                settings: settingsList().filter(item => item.key !== "PROVIDERS")
            });
            console_.reply("/api/models", {
                models: [],
                byRole: { MAIN: [], L1: [], L2: [], L3: [], SUMMARY: [] },
                errors: {},
                roles: []
            });

            const dialog = await openLlm();
            const row = dialog.querySelector('.setting[data-key="ENDPOINT_MAIN_MODEL"]');
            assert.ok(row, "the Main model row is still there");

            row.querySelector(".model-picker-trigger").dispatch("click");
            await sleep(30);

            const picker = document.querySelector(".modal.model-picker-modal");
            assert.ok(picker, "the picker opens");

            const options = [...picker.querySelectorAll(".model-option")].map(item => item.textContent.trim());
            assert.deepEqual(options, ["p1/current-model"], "only the value in effect, no dead default catalog");

            const clear = picker.querySelector(".model-picker-clear");
            assert.ok(clear, "the Clear action is offered");
            clear.dispatch("click");
            await sleep(20);

            assert.equal(document.querySelector(".modal.model-picker-modal"), null, "Clear closes the picker");
            const saved = console_.posted
                .filter(item => item.url === "/api/settings" && item.body && item.body.key === "ENDPOINT_MAIN_MODEL")
                .at(-1);
            assert.equal(saved.body.value, "", "Clear saves the model as empty");
        } finally {
            await closeAll();
        }
    });

    await test("C3-3: a failed model catalog is one banner with its kind's advice and Retry, not a message under every row", async () => {
        try {
            console_.reply("GET /api/settings", { settings: settingsList() });
            console_.reply("/api/models", { __status: 502, body: { error: "The p1 model endpoint returned HTTP 401.", kind: "auth", roles: [] } });
            /* a saved catalog-config key drops the cached catalog */
            await controller.saveSetting(baseUrl, { value: String(baseUrl.value ?? "") });

            const dialog = await openLlm();
            await waitFor(() => dialog.querySelector(".model-list-banner"), { label: "the model list banner" });
            const banners = dialog.querySelectorAll(".model-list-banner");
            assert.equal(banners.length, 1, "said once for the page");
            assert.match(banners[0].textContent, /Could not load models: The p1 model endpoint returned HTTP 401\. The provider refused the API key/);
            assert.equal(banners[0].dataset.kind, "auth");
            const hints = [...dialog.querySelectorAll(".setting .hint")].map(node => node.textContent);
            assert.ok(!hints.some(text => /Could not load models/.test(text)), "no row repeats the failure");

            console_.reply("/api/models", { models: ["auto-switch"], byRole: { MAIN: ["auto-switch"], L1: ["auto-switch"] }, errors: {} });
            const before = console_.posted.filter(item => item.url === "/api/models?refresh=1").length;
            button(banners[0], "Retry").dispatch("click");
            await waitFor(() => !dialog.querySelector(".model-list-banner"), { label: "the banner goes once the list loads" });
            assert.equal(console_.posted.filter(item => item.url === "/api/models?refresh=1").length, before + 1, "Retry refetches past the cache");
        } finally {
            await closeAll();
        }
    });

    /* leave the replies the later scenarios found */
    console_.reply("GET /api/settings", { settings: originalSettings });
};
