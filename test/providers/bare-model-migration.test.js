"use strict";

/*
|--------------------------------------------------------------------------|
| PROV-1: saved model values without their provider
|--------------------------------------------------------------------------|
|
| The load migration (BareModelRefs.migrateBareModelSettings) against an
| in-memory store and recorded provider lists — no network:
|
|   - a bare value exactly one provider lists → "provider/model"
|   - one several providers list, or none → cleared, never guessed
|   - an already qualified value, an environment value and a plain model
|     on an explicit endpoint are untouched
|   - a second run changes nothing and logs nothing (idempotent, once)
|   - a provider whose list fails defers the decision
|   - ENDPOINT_<ROLE>_FALLBACKS items and AGENT_OVERRIDES models too
| and the save check (assertNoBareModels) names the key.
|--------------------------------------------------------------------------|
*/

const assert = require("assert");
const path = require("path");

const REPO = path.resolve(__dirname, "..", "..");
const BareModelRefs = require(path.join(REPO, "agent", "providers", "BareModelRefs"));

const PROVIDERS = JSON.stringify([
    { id: "unified", type: "openai-compatible", baseUrl: "http://127.0.0.1:9/v1", apiKey: "" },
    { id: "openai", type: "openai-compatible", baseUrl: "http://127.0.0.1:9/v2", apiKey: "" }
]);

const LISTS = {
    unified: ["openrouter_p/stealth/tinsel-alpha", "shared-model", "only-unified"],
    openai: ["gpt-4o", "shared-model"]
};

const results = [];


async function test(name, fn) {

    try {
        await fn();
        results.push(true);
        console.log(`  ok   ${name}`);
    } catch (error) {
        results.push(false);
        console.log(`  FAIL ${name}`);
        console.log(`       ${error && error.stack || error}`);
    }
}


/* get/set/reset/sourceOf over saved overrides and an environment map */
function store(saved, env = {}) {

    const overrides = new Map(Object.entries({ PROVIDERS, ...saved }));

    return {
        overrides,
        get: key => (overrides.has(key) ? overrides.get(key) : env[key] !== undefined ? env[key] : ""),
        sourceOf: key => (overrides.has(key) ? "override" : env[key] !== undefined ? "environment" : "default"),
        set: (key, value) => { overrides.set(key, value); return value; },
        reset: key => { overrides.delete(key); return env[key] !== undefined ? env[key] : ""; }
    };
}


function recorder() {

    const entries = [];

    return { entries, record: (level, source, message, details) => entries.push({ level, source, message, details }) };
}


const lister = (lists = LISTS) => async id => {
    if (!lists[id]) throw new Error(`${id} is down`);
    return lists[id];
};


async function main() {

    console.log("bare model migration (PROV-1)");

    await test("a bare value exactly one provider lists is rewritten to provider/model", async () => {

        const settings = store({
            ENDPOINT_MAIN_MODEL: "openrouter_p/stealth/tinsel-alpha",
            ENDPOINT_L1_MODEL: "only-unified",
            ENDPOINT_L2_MODEL: "default/gpt-4o"
        });
        const logs = recorder();
        const report = await BareModelRefs.migrateBareModelSettings({ settings, listModels: lister(), logs });

        assert.strictEqual(settings.get("ENDPOINT_MAIN_MODEL"), "unified/openrouter_p/stealth/tinsel-alpha");
        assert.strictEqual(settings.get("ENDPOINT_L1_MODEL"), "unified/only-unified");
        assert.strictEqual(settings.get("ENDPOINT_L2_MODEL"), "openai/gpt-4o", "the old \"default/\" prefix is dropped");
        assert.deepStrictEqual(report.map(item => item.outcome), ["qualified", "qualified", "qualified"]);
        assert.strictEqual(logs.entries.length, 3);
        assert.ok(logs.entries.every(entry => entry.level === "warn"));
        assert.match(logs.entries[0].message, /^ENDPOINT_MAIN_MODEL: "openrouter_p\/stealth\/tinsel-alpha" named no provider; migrated to "unified\/openrouter_p\/stealth\/tinsel-alpha"/);
    });

    await test("an ambiguous or unknown bare value is cleared with a warning naming the key, never guessed", async () => {

        const settings = store({ ENDPOINT_MAIN_MODEL: "shared-model", ENDPOINT_SUMMARY_MODEL: "nowhere/model-z" });
        const logs = recorder();
        const report = await BareModelRefs.migrateBareModelSettings({ settings, listModels: lister(), logs });

        assert.strictEqual(settings.sourceOf("ENDPOINT_MAIN_MODEL"), "default", "cleared: the role is unset again");
        assert.strictEqual(settings.sourceOf("ENDPOINT_SUMMARY_MODEL"), "default");
        assert.deepStrictEqual(report.map(item => [item.key, item.outcome]), [
            ["ENDPOINT_MAIN_MODEL", "ambiguous"],
            ["ENDPOINT_SUMMARY_MODEL", "unknown"]
        ]);
        assert.match(logs.entries[0].message, /^ENDPOINT_MAIN_MODEL: "shared-model" names no provider and several providers list it \(unified\/shared-model, openai\/shared-model\); cleared/);
        assert.match(logs.entries[1].message, /^ENDPOINT_SUMMARY_MODEL: "nowhere\/model-z" .*no provider lists it; cleared/);
    });

    await test("qualified values, environment values and a plain model on an explicit endpoint are untouched", async () => {

        const qualified = store({ ENDPOINT_MAIN_MODEL: "openai/gpt-4o", ENDPOINT_L1_MODEL: "auto-switch" }, { ENDPOINT_L2_MODEL: "only-unified" });
        let listed = 0;
        const report = await BareModelRefs.migrateBareModelSettings({
            settings: qualified,
            listModels: async id => { listed += 1; return LISTS[id]; },
            logs: recorder()
        });
        assert.deepStrictEqual(report, []);
        assert.strictEqual(listed, 0, "nothing bare: no provider list is fetched");
        assert.strictEqual(qualified.get("ENDPOINT_MAIN_MODEL"), "openai/gpt-4o");
        assert.strictEqual(qualified.get("ENDPOINT_L2_MODEL"), "only-unified", "the environment is the operator's");

        const explicit = store({ ENDPOINT_MAIN_MODEL: "only-unified" }, { AGENT_BASE_URL: "http://127.0.0.1:9/v9" });
        assert.deepStrictEqual(await BareModelRefs.migrateBareModelSettings({ settings: explicit, listModels: lister(), logs: recorder() }), []);
        assert.strictEqual(explicit.get("ENDPOINT_MAIN_MODEL"), "only-unified", "it runs on the endpoint the operator set");
    });

    await test("a second run changes nothing and logs nothing (idempotent, logged once)", async () => {

        const settings = store({
            ENDPOINT_L3_MODEL: "gpt-4o",
            ENDPOINT_L3_FALLBACKS: JSON.stringify(["only-unified", "openai/gpt-4o", "shared-model", { provider: "openai", model: "x" }]),
            AGENT_OVERRIDES: JSON.stringify({ code_analysis: { model: "only-unified", temperature: 0.2 }, writer: { model: "shared-model" }, kept: { model: "openai/gpt-4o" } })
        });
        const logs = recorder();
        await BareModelRefs.migrateBareModelSettings({ settings, listModels: lister(), logs });

        const before = new Map(settings.overrides);
        const count = logs.entries.length;
        assert.deepStrictEqual(await BareModelRefs.migrateBareModelSettings({ settings, listModels: lister(), logs }), []);
        assert.deepStrictEqual(new Map(settings.overrides), before);
        assert.strictEqual(logs.entries.length, count);

        assert.strictEqual(settings.get("ENDPOINT_L3_MODEL"), "openai/gpt-4o");
        assert.deepStrictEqual(JSON.parse(settings.get("ENDPOINT_L3_FALLBACKS")), ["unified/only-unified", "openai/gpt-4o", { provider: "openai", model: "x" }],
            "a fallback item is qualified or dropped; a legacy spec object stays");
        assert.deepStrictEqual(JSON.parse(settings.get("AGENT_OVERRIDES")), {
            code_analysis: { model: "unified/only-unified", temperature: 0.2 },
            kept: { model: "openai/gpt-4o" }
        }, "an override left empty by the clear goes with it");
        assert.ok(logs.entries.some(entry => /^AGENT_OVERRIDES\[writer\]\.model: "shared-model" .*cleared/.test(entry.message)));
        assert.ok(logs.entries.some(entry => /^ENDPOINT_L3_FALLBACKS\[2\]: "shared-model"/.test(entry.message)));
    });

    await test("a fallback list or override map left empty is reset", async () => {

        const settings = store({
            ENDPOINT_MAIN_FALLBACKS: JSON.stringify(["nowhere-model"]),
            AGENT_OVERRIDES: JSON.stringify({ writer: { model: "shared-model" } })
        });
        await BareModelRefs.migrateBareModelSettings({ settings, listModels: lister(), logs: recorder() });
        assert.strictEqual(settings.sourceOf("ENDPOINT_MAIN_FALLBACKS"), "default");
        assert.strictEqual(settings.sourceOf("AGENT_OVERRIDES"), "default");
    });

    await test("while a provider's list cannot be loaded, an unproven value is kept (deferred)", async () => {

        const settings = store({ ENDPOINT_MAIN_MODEL: "only-unified", ENDPOINT_L1_MODEL: "shared-model" });
        const logs = recorder();
        const report = await BareModelRefs.migrateBareModelSettings({
            settings,
            listModels: lister({ unified: LISTS.unified }),
            logs
        });

        assert.strictEqual(settings.get("ENDPOINT_MAIN_MODEL"), "only-unified", "openai might list it too: not decided");
        assert.deepStrictEqual(report.map(item => item.outcome), ["deferred", "deferred"]);
        assert.match(logs.entries[0].message, /^ENDPOINT_MAIN_MODEL: "only-unified" .*kept and checked again/);
        assert.strictEqual(settings.get("ENDPOINT_L1_MODEL"), "shared-model");

        /* the next start, with every list loaded, decides */
        await BareModelRefs.migrateBareModelSettings({ settings, listModels: lister(), logs });
        assert.strictEqual(settings.get("ENDPOINT_MAIN_MODEL"), "unified/only-unified");
    });

    await test("a value changed while the lists load is the newer choice and stays", async () => {

        const settings = store({ ENDPOINT_MAIN_MODEL: "only-unified" });
        await BareModelRefs.migrateBareModelSettings({
            settings,
            listModels: async id => { settings.set("ENDPOINT_MAIN_MODEL", "openai/gpt-4o"); return LISTS[id]; },
            logs: recorder()
        });
        assert.strictEqual(settings.get("ENDPOINT_MAIN_MODEL"), "openai/gpt-4o");
    });

    await test("the save check refuses a bare value and names the key", () => {

        const settings = store({});
        const refuse = (key, value, pattern) => assert.throws(
            () => BareModelRefs.assertNoBareModels(key, value, settings),
            error => error.status === 400 && pattern.test(error.message),
            `${key} = ${value}`
        );

        refuse("ENDPOINT_MAIN_MODEL", "openrouter_p/stealth/tinsel-alpha", /^ENDPOINT_MAIN_MODEL: "openrouter_p\/stealth\/tinsel-alpha" does not name a provider\. .*PROVIDERS has: unified, openai/);
        refuse("ENDPOINT_L1_MODEL", "gpt-4o", /^ENDPOINT_L1_MODEL: "gpt-4o"/);
        refuse("ENDPOINT_SUMMARY_FALLBACKS", '["openai/gpt-4o","shared-model"]', /^ENDPOINT_SUMMARY_FALLBACKS\[1\]: "shared-model"/);
        refuse("AGENT_OVERRIDES", '{"writer":{"model":"default/gpt-4o"}}', /^AGENT_OVERRIDES\[writer\]\.model: "default\/gpt-4o"/);

        for (const [key, value] of [
            ["ENDPOINT_MAIN_MODEL", "unified/openrouter_p/stealth/tinsel-alpha"],
            ["ENDPOINT_MAIN_MODEL", ""],
            ["ENDPOINT_L1_FALLBACKS", '["openai/gpt-4o",{"provider":"openai","model":"x"}]'],
            ["AGENT_OVERRIDES", '{"writer":{"temperature":0.3},"x":{"model":"openai/gpt-4o"}}'],
            ["MAX_ITERATIONS", "gpt-4o"]
        ]) {
            BareModelRefs.assertNoBareModels(key, value, settings);
        }

        const explicit = store({ PROVIDERS: "" }, { AGENT_BASE_URL: "http://127.0.0.1:9/v9" });
        BareModelRefs.assertNoBareModels("ENDPOINT_MAIN_MODEL", "qwen/qwen-2.5", explicit);
        BareModelRefs.assertNoBareModels("ENDPOINT_MAIN_MODEL", "gpt-4o", explicit);
    });

    const passed = results.filter(Boolean).length;
    console.log(`\n${passed}/${results.length} passed`);
    process.exit(passed === results.length ? 0 : 1);
}


main();
