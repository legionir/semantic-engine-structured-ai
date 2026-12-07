"use strict";

/*
| e2e.test.js: RT-14 — lean tool declarations never take a tool away.
|
| TOOL_DECLARATIONS=lean is the default: a file task's requests leave the
| dashboard, discussion, MCP-admin and scheduling groups out of `tools`.
| A deferred tool must still run, in the same run, when the model calls it
| by name, and once called it is declared on the following requests.
*/

const assert = require("assert");


module.exports = async function deferredToolRunsWhenCalledCases({ finalAction, runAgent, startStub, test }) {

    await test("a deferred tool the model calls by name runs in the same run (RT-14)", async () => {

        const declared = request => (Array.isArray(request.tools) ? request.tools : [])
            .map(tool => tool?.function?.name)
            .filter(Boolean);

        const stub = await startStub((request, index) => {

            if (index === 1) {
                return {
                    message: {
                        role: "assistant",
                        content: null,
                        tool_calls: [{
                            id: "deferred_1",
                            type: "function",
                            function: { name: "dashboard_widgets", arguments: "{}" }
                        }]
                    }
                };
            }

            return { message: finalAction("listed the widgets") };
        });

        const run = await runAgent(stub.port, { TOOL_DECLARATIONS: "lean" });

        await stub.close();

        try {
            assert.equal(run.code, 0, run.stdout + run.stderr);
            assert.ok(stub.state.requests.length >= 2, "the run went on after the call");

            const [first, second] = stub.state.requests;

            assert.ok(declared(first).length > 0, "the first request declares tools");
            assert.ok(declared(first).includes("fs_read"), "core tools stay declared");
            assert.equal(declared(first).includes("dashboard_widgets"), false, "lean leaves the dashboard group out");

            const toolMessage = second.messages.find(message => message.role === "tool" && message.tool_call_id === "deferred_1");
            assert.ok(toolMessage, "the deferred call was answered in the same run");

            const result = JSON.parse(toolMessage.content);
            assert.equal(result.success, true, toolMessage.content);
            assert.doesNotMatch(toolMessage.content, /not allowed|unknown tool/i);

            assert.ok(declared(second).includes("dashboard_widgets"), "a tool the conversation used is declared afterwards");
            assert.match(run.stdout, /listed the widgets/);
        } finally {
            run.cleanup();
        }
    });
};
