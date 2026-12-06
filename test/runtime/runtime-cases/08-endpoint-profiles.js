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

        settings.set("ENDPOINT_MAIN_MODEL", "house-model");
        settings.set("AGENT_BASE_URL", "http://house/v1");

        /* item 9: a role without a model of its own inherits MAIN's */
        assert.equal(runtime.endpointFor("MAIN", null).model, "house-model");
        assert.equal(runtime.endpointFor("MAIN", null).model_source, "layer");
        for (const role of ["L1", "L2", "L3", "SUMMARY"]) {
            const resolved = runtime.endpointFor(role, null);
            assert.equal(resolved.model, "house-model", `${role} inherits MAIN's model`);
            assert.equal(resolved.model_source, "inherited:MAIN");
            assert.equal(resolved.endpoint, "http://house/v1/chat/completions", `${role} runs on MAIN's endpoint`);
        }
        assert.equal(runtime.endpointFor("MAIN", null).base_url, "http://house/v1");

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
            runtime.endpointFor("SUMMARY", { model: "profile" }).model_source,
            "agent"
        );

        assert.equal(
            runtime.endpointFor("SUMMARY", { temperature: 0.9 }).temperature,
            0
        );

        /* an unconfigured role inherits MAIN */
        assert.equal(
            runtime.endpointFor("L3", null).model_source,
            "inherited:MAIN"
        );

        for (const key of [
            "ENDPOINT_L1_MODEL",
            "ENDPOINT_L2_BASE_URL",
            "ENDPOINT_L2_API_KEY",
            "ENDPOINT_SUMMARY_MODEL",
            "ENDPOINT_SUMMARY_TEMPERATURE",
            "AGENT_REASONING_EFFORT",
            "ENDPOINT_L1_REASONING_EFFORT",
            "ENDPOINT_MAIN_MODEL",
            "AGENT_BASE_URL"
        ]) {
            settings.reset(key);
        }
    });

    /* the priority is console pick > agent model > layer model; there is
       no default model any more — unset means empty, and the executor
       refuses to send */
    await test("the model priority runs console, agent, layer", async () => {

        try {
            /* nothing set: no model at all */
            assert.equal(
                runtime.endpointFor("L1", null).model,
                "",
                "with nothing configured there is no model"
            );
            assert.equal(
                runtime.endpointFor("L1", null).model_source,
                ""
            );

            /* a layer's own value is the base level */
            settings.set("ENDPOINT_L1_MODEL", "layer-model");
            assert.equal(
                runtime.endpointFor("L1", null).model,
                "layer-model",
                "the layer supplies the model"
            );
            assert.equal(
                runtime.endpointFor("L1", null).model_source,
                "layer"
            );

            /* the agent's own model beats the layer */
            assert.equal(
                runtime.endpointFor("L1", { model: "agent-model" }).model,
                "agent-model",
                "the agent model beats the layer"
            );

            /* a console pick (the REPL /model or CLI --model session
               pick) beats them all — for MAIN only (item 7) */
            runtime.setModelOverride("console-model");
            assert.equal(
                runtime.endpointFor("MAIN", { model: "agent-model" }).model,
                "console-model",
                "the console pick beats the agent model"
            );
            assert.equal(runtime.endpointFor("MAIN", null).model_source, "console");
            assert.equal(
                runtime.endpointFor("L1", null).model,
                "layer-model",
                "the console pick never reaches a sub-agent layer"
            );
            runtime.setModelOverride("");

            /* auto-switch means "no specific model" and falls through */
            assert.equal(
                runtime.endpointFor("L1", { model: "auto-switch" }).model,
                "layer-model",
                "an auto-switch agent falls to the layer"
            );
            settings.reset("ENDPOINT_L1_MODEL");
            assert.equal(
                runtime.endpointFor("L1", { model: "auto-switch" }).model,
                "",
                "with no layer there is no model"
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
                "",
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

            /* the session override is scoped: clearing it restores the layer */
            settings.set("ENDPOINT_MAIN_MODEL", "main-layer");
            runtime.setModelOverride("session-model");
            assert.equal(runtime.endpointFor("MAIN", null).model, "session-model");
            runtime.setModelOverride("");
            assert.equal(
                runtime.endpointFor("MAIN", null).model,
                "main-layer",
                "clearing the session pick restores the layer model"
            );
            settings.reset("ENDPOINT_MAIN_MODEL");
        } finally {
            runtime.setModelOverride("");
            settings.reset("ENDPOINT_L1_MODEL");
            settings.reset("AGENT_OVERRIDES");
        }
    });
};
