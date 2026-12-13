"use strict";

/*
| LLM settings → Providers: each provider has an Enable/Disable switch.
| The switch posts to /api/settings/providers/<id>/enabled; the saved
| PROVIDERS it answers with replaces the console's copy, so the provider's
| models leave (or come back to) the layer pickers at once, and its config
| is never deleted. A default model pointing at a disabled provider is
| refused with a reason.
*/

const assert = require("assert");
const path = require("path");
const { pathToFileURL } = require("url");
const { waitFor } = require("../../helpers/wait-for");


const BASE = [
    { id: "t1", type: "openai", baseUrl: "https://api.t1.example/v1", apiKey: "" },
    { id: "t2", type: "anthropic", baseUrl: "https://api.t2.example", apiKey: "${secret:PROVIDER_t2}", maxTokens: 2048 }
];

const setting = (key, group, value, extra = {}) => ({ key, group, type: "string", value, source: "default", description: "", ...extra });

const settingsWith = providers => [
    setting("PROVIDERS", "endpoint", JSON.stringify(providers)),
    setting("AGENT_PROVIDER", "endpoint", "openai-compatible", { type: "enum", values: ["openai-compatible", "openai", "anthropic"] }),
    setting("ENDPOINT_MAIN_MODEL", "endpoint.main", "t1/a-model"),
    setting("ENDPOINT_L1_MODEL", "endpoint.l1", ""),
    setting("ENDPOINT_L2_MODEL", "endpoint.l2", ""),
    setting("ENDPOINT_L3_MODEL", "endpoint.l3", ""),
    setting("ENDPOINT_SUMMARY_MODEL", "endpoint.summary", "")
];


module.exports = async function providerToggle({ test, Modal, console_ }) {

    const harness = require("../harness");
    const { state } = await import(pathToFileURL(path.join(harness.PUBLIC_DIR, "app", "store.js")).href);
    const models = await import(pathToFileURL(path.join(harness.PUBLIC_DIR, "app", "providers-models.js")).href);
    const hub = await import(pathToFileURL(path.join(harness.PUBLIC_DIR, "app", "settings-hub.js")).href);
    const originalSettings = (await (await fetch("/api/settings")).json()).settings;

    const closeAll = async () => {
        for (let i = 0; i < 8 && document.querySelector(".modal-backdrop"); i++) {
            Modal.closeTop("test");
            await waitFor(() => true);
        }
    };
    const openLlm = async () => {
        document.getElementById("llmSettingsButton").dispatch("click");
        return waitFor(() => document.querySelector(".providers-section .provider-entry") && document.querySelector(".modal-backdrop .modal"), { label: "LLM settings" });
    };
    const toggleOf = id => document.querySelector(`.provider-entry[data-provider="${id}"] .provider-toggle`);

    console_.reply("GET /api/settings", { settings: settingsWith(BASE) });
    console_.reply("/api/models?provider=t1", { models: ["a-model", "b-model"] });
    console_.reply("/api/models?provider=t2", { models: ["c-model"] });
    console_.reply("POST /api/settings/providers/t2/enabled", {
        provider: { id: "t2", enabled: false },
        setting: settingsWith([BASE[0], { ...BASE[1], enabled: false }])[0]
    });

    await test("each provider has an Enable/Disable switch, on by default", async () => {
        try {
            state.settings = settingsWith(BASE);
            await openLlm();
            for (const id of ["t1", "t2"]) {
                const toggle = toggleOf(id);
                assert.ok(toggle, `${id} has a switch`);
                assert.equal(toggle.getAttribute("role"), "switch");
                assert.equal(toggle.getAttribute("aria-checked"), "true");
                assert.equal(toggle.getAttribute("aria-label"), `${id} enabled`);
                assert.equal(toggle.textContent.trim(), "Enabled");
            }
            assert.deepEqual(models.layerPickerGroups(state.settings.find(item => item.key === "ENDPOINT_L1_MODEL"), null).map(group => group.name), ["t1", "t2"]);
        } finally {
            await closeAll();
        }
    });

    await test("Disable posts the flag, keeps the config, and hides the provider's models from the pickers", async () => {
        try {
            await openLlm();
            const before = console_.posted.length;
            toggleOf("t2").dispatch("click");
            await waitFor(() => toggleOf("t2")?.getAttribute("aria-checked") === "false", { label: "the switch turns off" });

            const posts = console_.posted.slice(before).filter(item => item.method === "POST");
            assert.deepEqual(posts.map(item => [item.url, item.body]), [["/api/settings/providers/t2/enabled", { enabled: false }]], "one call to the switch API, no PROVIDERS rewrite from the client");

            const row = document.querySelector('.provider-entry[data-provider="t2"]');
            assert.ok(row.classList.contains("is-disabled"));
            assert.equal(toggleOf("t2").textContent.trim(), "Disabled");
            assert.ok(row.querySelector(".setting-key").textContent.includes("api.t2.example"), "the provider's config is still listed");

            const saved = JSON.parse(state.settings.find(item => item.key === "PROVIDERS").value);
            assert.deepEqual(saved[1], { ...BASE[1], enabled: false }, "the entry is kept with enabled:false");

            for (const key of ["ENDPOINT_MAIN_MODEL", "ENDPOINT_L1_MODEL", "ENDPOINT_SUMMARY_MODEL"]) {
                const groups = models.layerPickerGroups(state.settings.find(item => item.key === key), null);
                assert.deepEqual(groups.map(group => group.name), ["t1"], `${key}: the disabled provider has no group`);
            }
            assert.match(hub.qualifiedRefProblem("t2/c-model", state.settings.find(item => item.key === "PROVIDERS")), /disabled/, "a default model on a disabled provider is refused");
            assert.equal(hub.qualifiedRefProblem("t1/a-model", state.settings.find(item => item.key === "PROVIDERS")), null);
            /* the server now answers with the disabled entry */
            console_.reply("GET /api/settings", { settings: settingsWith([BASE[0], { ...BASE[1], enabled: false }]) });
        } finally {
            await closeAll();
        }
    });

    await test("a refused switch says why and changes nothing", async () => {
        try {
            console_.reply("POST /api/settings/providers/t1/enabled", { __status: 404, body: { error: 'unknown provider "t1"' } });
            await openLlm();
            toggleOf("t1").dispatch("click");
            await waitFor(() => document.querySelector(".providers-section .provider-section-error"), { label: "the error" });
            assert.match(document.querySelector(".providers-section .provider-section-error").textContent, /unknown provider "t1"/);
            assert.equal(toggleOf("t1").getAttribute("aria-checked"), "true");
        } finally {
            await closeAll();
        }
    });

    await test("Enable brings the provider's group back", async () => {
        try {
            console_.reply("POST /api/settings/providers/t2/enabled", {
                provider: { id: "t2", enabled: true },
                setting: settingsWith(BASE)[0]
            });
            await openLlm();
            await waitFor(() => toggleOf("t2")?.getAttribute("aria-checked") === "false", { label: "t2 is listed as disabled" });
            toggleOf("t2").dispatch("click");
            await waitFor(() => toggleOf("t2")?.getAttribute("aria-checked") === "true", { label: "the switch turns on" });
            assert.deepEqual(JSON.parse(state.settings.find(item => item.key === "PROVIDERS").value), BASE);
            assert.deepEqual(models.layerPickerGroups(state.settings.find(item => item.key === "ENDPOINT_L1_MODEL"), null).map(group => group.name), ["t1", "t2"]);
        } finally {
            await closeAll();
        }
    });

    console_.reply("GET /api/settings", { settings: originalSettings });
    state.settings = originalSettings;
};
