"use strict";

/*
| runtime.test.js: endpoint profiles
|
| Runs inside runtime.test.js, in order, with what the runner set up
| (passed in `ctx`); a test here may rely on what an earlier group did.
*/

const assert = require("assert");


module.exports = async function endpointProfilesCases(ctx) {

    const {
        runtime,
        settings,
        test
    } = ctx;

    /* ---------------------------------------------------------------- */
    console.log("\nendpoint profiles");

    await test("each role resolves its own endpoint, key, model and temperature", async () => {

        /* item 32: an environment AGENT_MODEL is the last resort, so the
           layer and profile assertions below keep their meaning */
        const previousModel = process.env.AGENT_MODEL;
        process.env.AGENT_MODEL = "house-model";
        settings.set("AGENT_BASE_URL", "http://house/v1");

        /* everything inherits until a role is configured */
        for (const role of ["MAIN", "L1", "L2", "L3", "SUMMARY"]) {

            const resolved =
                runtime.endpointFor(role, null);

            assert.equal(resolved.model, "house-model");
            assert.equal(resolved.base_url, "http://house/v1");
        }

        settings.set("ENDPOINT_L1_MODEL", "mid-model");
        settings.set("ENDPOINT_L2_BASE_URL", "http://cheap/v1");
        settings.set("ENDPOINT_L2_API_KEY", "cheap-key");
        settings.set("ENDPOINT_SUMMARY_MODEL", "tiny-model");
        settings.set("ENDPOINT_SUMMARY_TEMPERATURE", 0);
        settings.set("AGENT_REASONING_EFFORT", "medium");
        settings.set("ENDPOINT_L1_REASONING_EFFORT", "high");

        assert.equal(
            runtime.endpointFor("L1", null).model,
            "mid-model"
        );

        const level2 =
            runtime.endpointFor("L2", null);

        assert.equal(level2.base_url, "http://cheap/v1");
        assert.equal(level2.api_key, "cheap-key");
        assert.equal(level2.endpoint, "http://cheap/v1/chat/completions");
        assert.equal(level2.reasoning_effort, "medium", "unset layer effort inherits AGENT_REASONING_EFFORT");
        assert.equal(runtime.endpointFor("L1", null).reasoning_effort, "high", "a layer-specific effort overrides the agent default");

        const request = runtime.buildAgentRequest({
            messages: [{ role: "user", content: "test" }],
            agentDefinition: null,
            tools: [],
            responseFormat: null,
            role: "L1"
        });
        assert.equal(request.reasoning_effort, "high");

        const runContext = runtime.runManager.createRun({ reasoningEffort: "low" });
        const runEffort = await runtime.runManager.execute(
            runContext,
            () => runtime.endpointFor("L2", null).reasoning_effort
        );
        assert.equal(runEffort, "low", "a per-task effort selection overrides all endpoint layers");

        /* item 32: the profile's own model outranks the role's layer */
        assert.equal(
            runtime.endpointFor("SUMMARY", { model: "profile" }).model,
            "profile"
        );

        assert.equal(
            runtime.endpointFor("SUMMARY", { temperature: 0.9 }).temperature,
            0
        );

        /* an unconfigured role still inherits */
        assert.equal(
            runtime.endpointFor("L3", null).model,
            "house-model"
        );

        for (const key of [
            "ENDPOINT_L1_MODEL",
            "ENDPOINT_L2_BASE_URL",
            "ENDPOINT_L2_API_KEY",
            "ENDPOINT_SUMMARY_MODEL",
            "ENDPOINT_SUMMARY_TEMPERATURE",
            "AGENT_REASONING_EFFORT",
            "ENDPOINT_L1_REASONING_EFFORT",
            "AGENT_BASE_URL"
        ]) {
            settings.reset(key);
        }

        if (previousModel === undefined) {
            delete process.env.AGENT_MODEL;
        } else {
            process.env.AGENT_MODEL = previousModel;
        }
    });

    await test("depth maps to a role, and deep agents share the last one", async () => {

        assert.equal(runtime.roleForDepth(0), "MAIN");
        assert.equal(runtime.roleForDepth(1), "L1");
        assert.equal(runtime.roleForDepth(2), "L2");
        assert.equal(runtime.roleForDepth(3), "L3");
        assert.equal(runtime.roleForDepth(9), "L3");
    });

    /* item 32: console pick > agent model > layer model > AGENT_MODEL,
       with "auto-switch" meaning "no specific model" at every level */
    await test("the model priority runs console, agent, layer, AGENT_MODEL", async () => {

        const previousModel = process.env.AGENT_MODEL;
        process.env.AGENT_MODEL = "default-model";

        try {
            /* state 4: nothing else set → AGENT_MODEL */
            assert.equal(
                runtime.endpointFor("L1", null).model,
                "default-model",
                "the AGENT_MODEL default is the last resort"
            );

            /* state 3: a layer beats AGENT_MODEL */
            settings.set("ENDPOINT_L1_MODEL", "layer-model");
            assert.equal(
                runtime.endpointFor("L1", null).model,
                "layer-model",
                "the layer beats the AGENT_MODEL default"
            );

            /* state 2: the agent's own model beats the layer */
            assert.equal(
                runtime.endpointFor("L1", { model: "agent-model" }).model,
                "agent-model",
                "the agent model beats the layer"
            );

            /* state 1: a console pick (the REPL /model session pick) beats them all */
            runtime.setModelOverride("console-model");
            assert.equal(
                runtime.endpointFor("L1", { model: "agent-model" }).model,
                "console-model",
                "the console pick beats the agent model"
            );
            assert.equal(
                runtime.endpointFor("L1", null).model,
                "console-model",
                "the console pick beats the layer too"
            );
            runtime.setModelOverride("");

            /* a settings-saved AGENT_MODEL is the default level, not a
               console pick: the layer's own provider/model wins over it */
            settings.set("AGENT_MODEL", "settings-model");
            assert.equal(
                runtime.endpointFor("L1", null).model,
                "layer-model",
                "a Global-config AGENT_MODEL save does not beat the layer"
            );
            settings.reset("AGENT_MODEL");

            /* auto-switch means "no specific model" and falls through */
            assert.equal(
                runtime.endpointFor("L1", { model: "auto-switch" }).model,
                "layer-model",
                "an auto-switch agent falls to the layer"
            );
            settings.reset("ENDPOINT_L1_MODEL");
            assert.equal(
                runtime.endpointFor("L1", { model: "auto-switch" }).model,
                "default-model",
                "with no layer it falls all the way to AGENT_MODEL"
            );

            /* item 38: AGENT_OVERRIDES edits an agent's model without
               touching agents.json */
            settings.set("AGENT_OVERRIDES", JSON.stringify({
                "code_analysis": { "model": "override-model", "temperature": 0.7 }
            }));
            const overridden = runtime.endpointFor("MAIN", { name: "code_analysis", model: "auto-switch" });
            assert.equal(overridden.model, "override-model", "AGENT_OVERRIDES supplies the model");
            assert.equal(overridden.temperature, 0.7, "AGENT_OVERRIDES supplies the temperature");
            assert.equal(
                runtime.endpointFor("MAIN", { name: "git_analysis", model: "auto-switch" }).model,
                "default-model",
                "other agents are untouched"
            );
            settings.reset("AGENT_OVERRIDES");

            /* item 33: a persona's own model wins over its role layer */
            settings.set("ENDPOINT_L1_MODEL", "layer-model");
            assert.equal(
                runtime.endpointFor("L1", { model: "persona-model" }).model,
                "persona-model",
                "a persona model runs on that model"
            );
        } finally {
            runtime.setModelOverride("");
            settings.reset("ENDPOINT_L1_MODEL");
            settings.reset("AGENT_MODEL");
            settings.reset("AGENT_OVERRIDES");
            if (previousModel === undefined) {
                delete process.env.AGENT_MODEL;
            } else {
                process.env.AGENT_MODEL = previousModel;
            }
        }
    });
};
