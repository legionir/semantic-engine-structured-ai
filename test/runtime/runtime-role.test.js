"use strict";

/*
| Runtime message roles (RT-12, R30)
|
| run_status, runtime_notice and sub_agent_results are injected by the
| runtime, not typed by the user. On the wire they must leave as system
| messages: the model never answers them like a user request, and the
| trust boundary between the two stays visible in every request.
*/

const assert = require("assert");
const path = require("path");

const REPO = path.resolve(__dirname, "..", "..");
const { wireRole } = require(path.join(REPO, "agent", "prompt", "RuntimeRole"));

const results = [];

async function test(name, fn) {
    try {
        await fn();
        results.push(true);
        console.log(`  ok   ${name}`);
    } catch (error) {
        results.push(false);
        console.log(`  FAIL ${name}\n       ${error && error.stack || error}`);
    }
}

async function main() {

    await test("run_status, runtime_notice and sub_agent_results leave as system", () => {
        assert.equal(wireRole({ role: "user", runtime: true, content: "{}" }), "system");
        for (const type of ["run_status", "runtime_notice", "sub_agent_results"]) {
            const message = {
                role: "user",
                content: JSON.stringify({ type, note: "runtime" })
            };
            assert.equal(wireRole(message), "system", `${type} -> system`);
        }
    });

    await test("a real user message and the ordinary history keep their role", () => {
        assert.equal(wireRole({ role: "user", content: "compare both projects" }), "user");
        assert.equal(wireRole({ role: "assistant", content: "ok" }), "assistant");
        assert.equal(wireRole({ role: "tool", content: "result" }), "tool");
    });

    await test("runtime-looking JSON from the user is still honoured by type", () => {
        assert.equal(wireRole({
            role: "user",
            content: JSON.stringify({ type: "sub_agent_results", results: [] })
        }), "system");
        assert.equal(wireRole({
            role: "user",
            content: JSON.stringify({ type: "project_context", project: {} })
        }), "user", "project_context is a user-side envelope, not a runtime one");
        assert.equal(wireRole({ role: "user", content: "not json {" }), "user");
        assert.equal(wireRole({ role: "user", content: "{ broken json" }), "user");
    });

    const passed = results.filter(Boolean).length;
    console.log(`\n${passed}/${results.length} passed`);
    process.exit(passed === results.length ? 0 : 1);

}

main().catch(error => {
    console.error(error);
    process.exit(1);
});
