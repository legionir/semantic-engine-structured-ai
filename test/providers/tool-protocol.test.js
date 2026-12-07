"use strict";

const assert = require("assert");
const RequestBuilder = require("../../agent/prompt/RequestBuilder");
const settings = require("../../agent/config");
const compatibility = require("../../agent/providers/RequestCompatibility");


const previousProtocol = settings.get("TOOL_PROTOCOL");
const previousDeclarations = settings.get("TOOL_DECLARATIONS");

let model = "model-a";
const endpoint = "https://provider.test/v1/chat/completions";
const provider = { name: "openai-compatible", baseUrl: endpoint };
const builder = new RequestBuilder({
    endpointFor: () => ({ endpoint, model, temperature: 0.2 }),
    RESPONSE_FORMAT_OF: () => ({
        type: "json_schema",
        json_schema: { name: "action", schema: { type: "object" } }
    })
});

const options = {
    messages: [{ role: "user", content: "Run the task" }],
    agentDefinition: { name: "main_agent" },
    tools: [{
        type: "function",
        function: {
            name: "fs_read",
            description: "Read a file",
            parameters: {
                type: "object",
                properties: { path: { type: "string" } },
                required: ["path"]
            }
        }
    }],
    responseFormat: {},
    role: null
};

try {
    settings.set("TOOL_DECLARATIONS", "all");
    settings.set("TOOL_PROTOCOL", "auto");
    compatibility.forgetLearned();

    const initial = builder.build(options);
    assert.equal(initial.tool_protocol, "native");
    assert.equal(initial.tool_protocol_mode, "auto");
    assert.ok(initial.tools.some(item => item.function?.name === "final_answer"));
    assert.equal(initial.response_format, undefined);
    assert.equal(initial.parallel_tool_calls, false);

    compatibility.learnToolProtocol(provider, { model }, "envelope");
    const learned = builder.build(options);
    assert.equal(learned.tool_protocol, "envelope");
    assert.equal(learned.tools, undefined);
    assert.equal(learned.parallel_tool_calls, undefined);
    assert.ok(learned.response_format);

    model = "model-b";
    const otherModel = builder.build(options);
    assert.equal(otherModel.tool_protocol, "native", "protocol learning is isolated per model");
    assert.ok(Array.isArray(otherModel.tools));
    assert.equal(otherModel.response_format, undefined);

    model = "model-a";
    settings.set("TOOL_PROTOCOL", "native");
    assert.equal(builder.build(options).tool_protocol, "native", "explicit native overrides learned envelope");

    compatibility.learnToolProtocol(provider, { model }, "native");
    settings.set("TOOL_PROTOCOL", "envelope");
    assert.equal(builder.build(options).tool_protocol, "envelope", "explicit envelope overrides learned native");

    console.log("  ok   RequestBuilder selects and learns one tool protocol per provider/model");
    console.log("\n1/1 passed");
} finally {
    compatibility.forgetLearned();
    settings.set("TOOL_PROTOCOL", previousProtocol || "auto");
    settings.set("TOOL_DECLARATIONS", previousDeclarations || "all");
}
