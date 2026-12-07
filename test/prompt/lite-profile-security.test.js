"use strict";

const assert = require("assert");
const LiteProfile = require("../../agent/prompt/LiteProfile");
const ToolLoad = require("../../agent/prompt/ToolLoad");

const LITE_TOOLS = LiteProfile.LITE_TOOLS;
const originalProfile = process.env.AGENT_PROFILE;
const originalL1Profile = process.env.ENDPOINT_L1_PROFILE;

function run(name, fn) {
    try {
        fn();
        console.log(`  ok   ${name}`);
        return true;
    } catch (error) {
        console.log(`  FAIL ${name}\n       ${error.stack || error}`);
        return false;
    }
}

function main() {
    const results = [];

    results.push(run("L1 lite profile never expands an explicit read-only allowlist", () => {
        process.env.AGENT_PROFILE = "full";
        process.env.ENDPOINT_L1_PROFILE = "lite";

        const definition = {
            name: "security_analysis",
            tools: ["fs_read", "fs_list"],
            skills: ["security"],
            delegation: { enabled: true, max_depth: 2, max_children: 2 }
        };
        const profile = LiteProfile.applyToAgentProfile(definition, "L1");

        assert.deepStrictEqual(profile.tools, ["fs_read", "fs_list"]);
        assert.deepStrictEqual(profile.skills, []);
        assert.strictEqual(profile.delegation.enabled, false);
        assert.strictEqual(profile.delegation.max_depth, 0);
        assert.strictEqual(profile.delegation.max_children, 0);
    }));

    results.push(run("L1 lite profile intersects broad grants with its compact tool set", () => {
        process.env.AGENT_PROFILE = "full";
        process.env.ENDPOINT_L1_PROFILE = "lite";

        const definition = { name: "limited_agent", tools: ["fs_read", "fs_write", "fs_delete", "mcp_build"] };
        assert.deepStrictEqual(LiteProfile.applyToAgentProfile(definition, "L1").tools, ["fs_read", "fs_write"]);
    }));

    results.push(run("L1 wildcard grant receives only the compact tool set", () => {
        process.env.AGENT_PROFILE = "full";
        process.env.ENDPOINT_L1_PROFILE = "lite";

        const definition = { name: "general_agent", tools: ["*"] };
        assert.deepStrictEqual(LiteProfile.applyToAgentProfile(definition, "L1").tools, [...LITE_TOOLS]);
    }));

    results.push(run("non-L1 profiles are unchanged", () => {
        process.env.AGENT_PROFILE = "full";
        process.env.ENDPOINT_L1_PROFILE = "lite";

        const definition = { name: "deep_agent", tools: ["*"], skills: ["x"] };
        assert.strictEqual(LiteProfile.applyToAgentProfile(definition, "L2"), definition);
    }));

    const declarations = [
        ...Object.keys(ToolLoad.CATEGORY_OF).map(name => ({ type: "function", function: { name } })),
        { type: "function", function: { name: "fs_read" } }
    ];

    results.push(run("natural weekday cadence requests expose scheduling tools", () => {
        const result = ToolLoad.selectToolLoad(declarations, {
            mode: "lean",
            history: [{ role: "user", content: "Have this run every weekday morning." }]
        });
        assert.ok(result.declarations.some(item => item.function.name === "schedule_create"));
        assert.ok(!result.deferred.includes("schedule_create"));
    }));

    results.push(run("ordinary file requests still defer scheduling tools", () => {
        const result = ToolLoad.selectToolLoad(declarations, {
            mode: "lean",
            history: [{ role: "user", content: "Read this file and explain it." }]
        });
        assert.ok(!result.declarations.some(item => item.function.name === "schedule_create"));
        assert.ok(result.deferred.includes("schedule_create"));
    }));

    if (originalProfile === undefined) delete process.env.AGENT_PROFILE;
    else process.env.AGENT_PROFILE = originalProfile;
    if (originalL1Profile === undefined) delete process.env.ENDPOINT_L1_PROFILE;
    else process.env.ENDPOINT_L1_PROFILE = originalL1Profile;

    const failed = results.filter(ok => !ok).length;
    console.log(`\n${results.length - failed}/${results.length} passed`);
    process.exitCode = failed ? 1 : 0;
}

main();
