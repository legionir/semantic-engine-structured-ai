"use strict";

const assert = require("assert");

module.exports = async function autoToolProtocolCases({
    action,
    finalAction,
    runAgent,
    startStub,
    test
}) {

    await test("auto learns envelope when a provider rejects native tools and keeps one channel per request", async () => {

        const stub = await startStub((request, index) => {

            if (index === 1) {
                return {
                    status: 400,
                    body: {
                        error: {
                            type: "invalid_request_error",
                            message: "Unsupported parameter: tools"
                        }
                    }
                };
            }

            if (index === 2) {
                return {
                    message: action({
                        action: "tool_call",
                        tool_calls: [
                            {
                                id: "read_after_fallback",
                                name: "fs_read",
                                arguments: { path: "notes.txt" },
                                depends_on: []
                            }
                        ]
                    })
                };
            }

            return {
                message: finalAction("auto selected the envelope protocol")
            };
        });

        const run = await runAgent(stub.port, { TOOL_PROTOCOL: "auto" });

        await stub.close();

        assert.equal(run.code, 0, run.stdout + run.stderr);
        assert.equal(stub.state.requests.length, 3);

        const [nativeRequest, envelopeRequest, learnedEnvelopeRequest] = stub.state.requests;

        assert.ok(Array.isArray(nativeRequest.tools), "unknown providers start with native tools");
        assert.equal(nativeRequest.response_format, undefined, "native mode never sends a competing envelope schema");
        assert.equal(nativeRequest.parallel_tool_calls, false);

        for (const request of [envelopeRequest, learnedEnvelopeRequest]) {
            assert.equal(request.tools, undefined, "envelope mode omits the native tools channel");
            assert.ok(request.response_format, "envelope mode sends the JSON response schema");
            assert.equal(request.parallel_tool_calls, undefined);
        }

        run.cleanup();
    });
};
"use strict";

const assert = require("assert");

module.exports = async function autoToolProtocolCases({
    action,
    finalAction,
    runAgent,
    startStub,
    test
}) {

    await test("auto learns envelope when a provider rejects native tools and keeps one channel per request", async () => {

        const stub = await startStub((request, index) => {

            if (index === 1) {
                return {
                    status: 400,
                    body: {
                        error: {
                            type: "invalid_request_error",
                            message: "Unsupported parameter: tools"
                        }
                    }
                };
            }

            if (index === 2) {
                return {
                    message: action({
                        action: "tool_call",
                        tool_calls: [
                            {
                                id: "read_after_fallback",
                                name: "fs_read",
                                arguments: { path: "notes.txt" },
                                depends_on: []
                            }
                        ]
                    })
                };
            }

            return {
                message: finalAction("auto selected the envelope protocol")
            };
        });

        const run = await runAgent(stub.port, { TOOL_PROTOCOL: "auto" });

        await stub.close();

        assert.equal(run.code, 0, run.stdout + run.stderr);
        assert.equal(stub.state.requests.length, 3);

        const [nativeRequest, envelopeRequest, learnedEnvelopeRequest] = stub.state.requests;

        assert.ok(Array.isArray(nativeRequest.tools), "unknown providers start with native tools");
        assert.equal(nativeRequest.response_format, undefined, "native mode never sends a competing envelope schema");
        assert.equal(nativeRequest.parallel_tool_calls, false);

        for (const request of [envelopeRequest, learnedEnvelopeRequest]) {
            assert.equal(request.tools, undefined, "envelope mode omits the native tools channel");
            assert.ok(request.response_format, "envelope mode sends the JSON response schema");
            assert.equal(request.parallel_tool_calls, undefined);
        }

        run.cleanup();
    });
};
