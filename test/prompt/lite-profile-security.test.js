"use strict";

const assert = require("assert");
const LiteProfile = require("../../agent/prompt/LiteProfile");
const ToolLoad = require("../../agent/prompt/ToolLoad");
const settings = require("../../agent/config");

const LITE_TOOLS = LiteProfile.LITE_TOOLS;
const originalProfile = settings.get("AGENT_PROFILE");
const originalL1Profile = settings.get("ENDPOINT_L1_PROFILE");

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
        settings.set("AGENT_PROFILE", "full");
        settings.set("ENDPOINT_L1_PROFILE", "lite");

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
        settings.set("AGENT_PROFILE", "full");
        settings.set("ENDPOINT_L1_PROFILE", "lite");

        const definition = { name: "limited_agent", tools: ["fs_read", "fs_write", "fs_delete", "mcp_build"] };
        assert.deepStrictEqual(LiteProfile.applyToAgentProfile(definition, "L1").tools, ["fs_read", "fs_write"]);
    }));

    results.push(run("L1 wildcard grant receives only the compact tool set", () => {
        settings.set("AGENT_PROFILE", "full");
        settings.set("ENDPOINT_L1_PROFILE", "lite");

        const definition = { name: "general_agent", tools: ["*"] };
        assert.deepStrictEqual(LiteProfile.applyToAgentProfile(definition, "L1").tools, [...LITE_TOOLS]);

        const scalarWildcard = { name: "scalar_wildcard_agent", tools: "*" };
        assert.deepStrictEqual(LiteProfile.applyToAgentProfile(scalarWildcard, "L1").tools, [...LITE_TOOLS]);
    }));

    results.push(run("non-L1 profiles are unchanged", () => {
        settings.set("AGENT_PROFILE", "full");
        settings.set("ENDPOINT_L1_PROFILE", "lite");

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

    results.push(run("remind-me requests expose scheduling tools", () => {
        const result = ToolLoad.selectToolLoad(declarations, {
            mode: "lean",
            history: [{ role: "user", content: "Remind me to rerun tests tomorrow." }]
        });
        assert.ok(result.declarations.some(item => item.function.name === "schedule_create"));
        assert.ok(!result.deferred.includes("schedule_create"));
    }));

    results.push(run("scheduling categories survive later clarification turns", () => {
        const history = [
            { role: "user", content: "Remind me to rerun tests tomorrow." },
            { role: "user", content: "Set it for 9 AM." },
            { role: "user", content: "Use my local time." },
            { role: "user", content: "Only on weekdays." },
            { role: "user", content: "Give me a short notification." }
        ];
        const result = ToolLoad.selectToolLoad(declarations, { mode: "lean", history });
        assert.ok(result.declarations.some(item => item.function.name === "schedule_create"));
        assert.ok(!result.deferred.includes("schedule_create"));
    }));

    results.push(run("nightly cadence requests expose scheduling tools", () => {
        const result = ToolLoad.selectToolLoad(declarations, {
            mode: "lean",
            history: [{ role: "user", content: "Run the cleanup job nightly." }]
        });
        assert.ok(result.declarations.some(item => item.function.name === "schedule_create"));
        assert.ok(!result.deferred.includes("schedule_create"));
    }));

    results.push(run("numeric recurring intervals expose scheduling tools", () => {
        for (const content of ["Run the cleanup job every two days.", "Check backups every 3 hours."]) {
            const result = ToolLoad.selectToolLoad(declarations, {
                mode: "lean",
                history: [{ role: "user", content }]
            });
            assert.ok(result.declarations.some(item => item.function.name === "schedule_create"));
            assert.ok(!result.deferred.includes("schedule_create"));
        }
    }));

    results.push(run("ordinary file requests still defer scheduling tools", () => {
        const result = ToolLoad.selectToolLoad(declarations, {
            mode: "lean",
            history: [{ role: "user", content: "Read this file and explain it." }]
        });
        assert.ok(!result.declarations.some(item => item.function.name === "schedule_create"));
        assert.ok(result.deferred.includes("schedule_create"));
    }));

    settings.set("AGENT_PROFILE", originalProfile);
    settings.set("ENDPOINT_L1_PROFILE", originalL1Profile);

    const failed = results.filter(ok => !ok).length;
    console.log(`\n${results.length - failed}/${results.length} passed`);
    process.exitCode = failed ? 1 : 0;
}

main();
