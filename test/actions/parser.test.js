"use strict";

/*
|--------------------------------------------------------------------------
| Action Parser / Response Normalizer — EXECUTION_PLAN Phase 15
|--------------------------------------------------------------------------
|
| Locks the extracted kit against the historical parser/validator: valid
| actions stay valid, native tool calls produce the same envelope, error
| codes and response_diagnostics are unchanged, and strict/non-strict
| response_format still only changes the documented argument wording.
|--------------------------------------------------------------------------
*/

const assert = require("assert");
const fs = require("fs");
const { removeTempDirs } = require("../helpers/cleanup");
const os = require("os");
const path = require("path");

const WORKSPACE =
    fs.mkdtempSync(path.join(os.tmpdir(), "phase15-actions-"));

process.env.WORKSPACE_ROOT = WORKSPACE;
process.env.MAX_RUN_MS = "2000";
process.env.MAX_REQUEST_MS = "1000";

const REPO = path.resolve(__dirname, "..", "..");

const results = [];


async function test(name, fn) {

    try {

        await fn();
        results.push({ name, ok: true });
        console.log(`  ok   ${name}`);

    } catch (error) {

        results.push({ name, ok: false, error });
        console.log(`  FAIL ${name}`);
        console.log(`       ${error.message}`);

    }

}


function envelopeOf(content, extra = {}) {

    return {
        choices: [
            {
                message: {
                    role: "assistant",
                    content:
                        typeof content === "string"
                            ? content
                            : JSON.stringify(content),
                    ...extra
                }
            }
        ]
    };

}


async function main() {

    const runtime = require(path.join(REPO, "agent", "agent.js"));
    const actions = require(path.join(REPO, "agent", "actions"));
    const settings = require(path.join(REPO, "agent", "config"));

    const fixture =
        JSON.parse(
            fs.readFileSync(
                path.join(REPO, "test", "fixtures", "actions.json"),
                "utf8"
            )
        );


    await test("agent.js keeps the historical wrappers and exposes the actions kit", async () => {

        assert.equal(runtime.actions, actions);

        for (const name of [
            "parseStructuredResponse",
            "adaptNativeToolCalls",
            "parseToolArguments",
            "repairStructuredAction",
            "readModelAction",
            "isModelResponseError",
            "validateAction"
        ]) {

            assert.equal(typeof runtime[name], "function", `missing wrapper ${name}`);
            assert.equal(typeof actions[name], "function", `missing kit export ${name}`);
            assert.notEqual(
                runtime[name],
                actions[name],
                `${name} should stay a facade wrapper (Phase 15 / law 7)`
            );

        }

        const env = envelopeOf({
            version: "1.0",
            action: "final",
            tool_calls: null,
            delegations: null,
            response: { type: "text", content: "same" },
            data: null,
            error: null,
            performed: null
        });

        assert.deepEqual(
            runtime.parseStructuredResponse(env).structured,
            actions.parseStructuredResponse(env).structured
        );

    });


    await test("required tool arguments and their declared types are rejected before approval", async () => {

        const { createToolGraphRunner } =
            require(path.join(REPO, "agent", "runtime", "ToolGraphRunner"));

        let approvalRequests = 0;
        const hostContext = {
            settings: {
                get: key => key === "MAX_PARALLEL_TOOLS" ? 4 : settings.get(key)
            },
            assertRunActive() {},
            keepDeclaredArguments: actions.keepDeclaredArguments,
            POLICY_ENGINE: {
                async enforce() {
                    approvalRequests++;
                }
            },
            async enforceCrossProjectWrite() {
                approvalRequests++;
            },
            events: { emit() {} },
            logLine() {}
        };

        const runner = createToolGraphRunner({
            host: () => hostContext,
            assertToolAllowed() {},
            normalizeToolCalls: calls => calls,
            describeGraph: calls => ({
                shape: "single",
                waves: [[calls[0].id]]
            }),
            executeDependencyGraph: async ({ items, executor }) => {
                const results = [];
                for (const item of items) {
                    results.push(await executor(item, results));
                }
                return results;
            },
            resolveArgumentReferences: args => args,
            appendToolConversation() {}
        });

        const call = args => ({
            id: "invalid-write",
            name: "fs_write",
            arguments: args,
            depends_on: []
        });

        await assert.rejects(
            runner(
                [call({ path: "missing-content.txt" })],
                new Set(["fs_write"]),
                "main_agent"
            ),
            /content is required/
        );

        await assert.rejects(
            runner(
                [call({ path: "wrong-type.txt", content: 42 })],
                new Set(["fs_write"]),
                "main_agent"
            ),
            /"content" must be string, received integer/
        );

        assert.equal(approvalRequests, 0, "invalid calls must never reach policy or approval");
    });


    await test("valid tool_call, delegate and final actions parse and validate through the kit", async () => {

        for (const item of fixture.cases) {

            const env = envelopeOf(item.input);

            const parsed = actions.parseStructuredResponse(env);

            assert.equal(parsed.source, item.expected.parse_source);

            const action = actions.readModelAction(env);

            assert.equal(action.structured.action, item.expected.action);

            if (item.expected.tool_call_depends_on_injected) {

                assert.deepStrictEqual(
                    action.structured.tool_calls[0].depends_on,
                    item.expected.tool_call_depends_on_injected
                );

            }

            actions.validateAction(action.structured);

        }

    });


    await test("native tool calls produce the historical internal action", async () => {

        const message = {
            role: "assistant",
            content: null,
            tool_calls: [
                {
                    id: "call_abc",
                    type: "function",
                    function: {
                        name: "fs_list",
                        arguments: "{\"path\":\".\"}"
                    }
                },
                {
                    type: "function",
                    function: {
                        name: "git_status",
                        arguments: ""
                    }
                }
            ]
        };

        const adapted = actions.adaptNativeToolCalls(message);

        assert.equal(adapted.action, "tool_call");
        assert.equal(adapted.version, "1.0");
        assert.equal(adapted.tool_calls[0].id, "call_abc");
        assert.deepEqual(adapted.tool_calls[0].arguments, { path: "." });
        assert.equal(adapted.tool_calls[1].id, "native_call_2");
        assert.deepEqual(adapted.tool_calls[1].arguments, {});
        assert.equal(adapted.delegations, null);
        assert.equal(adapted.response, null);

        const parsed = actions.parseStructuredResponse({
            choices: [{ message }]
        });

        assert.equal(parsed.source, "native_tool_calls");
        actions.validateAction(parsed.structured);

    });


    await test("a generated id never collides with an explicit model id", async () => {

        const message = {
            role: "assistant",
            content: null,
            tool_calls: [
                {
                    id: "call_2",
                    type: "function",
                    function: { name: "fs_read", arguments: "{\"path\":\".\"}" }
                },
                {
                    type: "function",
                    function: { name: "fs_write", arguments: "{\"path\":\"a\"}" }
                }
            ]
        };

        const adapted = actions.adaptNativeToolCalls(message);

        assert.equal(adapted.tool_calls[0].id, "call_2", "the explicit id is kept");
        assert.equal(adapted.tool_calls[1].id, "native_call_2", "the generated id is out of the model's namespace");

        const parsed = actions.parseStructuredResponse({ choices: [{ message }] });
        actions.validateAction(parsed.structured);

        /* every call without an id is still identified, all distinct */
        const allMissing = actions.adaptNativeToolCalls({
            role: "assistant",
            content: null,
            tool_calls: [
                { type: "function", function: { name: "fs_read", arguments: "{}" } },
                { type: "function", function: { name: "fs_write", arguments: "{}" } }
            ]
        });

        assert.deepEqual(
            allMissing.tool_calls.map(call => call.id),
            ["native_call_1", "native_call_2"]
        );
    });


    await test("malformed text, missing id and empty-array delegation keep their error messages", async () => {

        const malformed = fixture.error_cases.find(entry => entry.name === "malformed_text");

        let thrown = null;

        try {

            actions.readModelAction(envelopeOf(malformed.input_content));

        } catch (error) {

            thrown = error;

        }

        assert.ok(thrown);
        assert.ok(thrown.message.startsWith(malformed.expected.message_prefix));
        assert.equal(actions.isModelResponseError(thrown), true);
        assert.equal(thrown.code, "UNREADABLE_RESPONSE");

        const missingId = fixture.error_cases.find(entry => entry.name === "tool_call_missing_id");

        thrown = null;

        /* plan P3: the reader repairs a missing id; the validator names it */
        assert.equal(actions.readModelAction(envelopeOf(missingId.input)).structured.tool_calls[0].id, "native_call_1");

        try {

            actions.validateAction(missingId.input);

        } catch (error) {

            thrown = error;

        }

        assert.ok(thrown);
        assert.ok(thrown.message.startsWith(missingId.expected.message_prefix));

        const emptyArrays =
            fixture.error_cases.find(
                entry => entry.name === "delegate_registered_agent_empty_arrays"
            );

        thrown = null;

        try {

            const action = actions.readModelAction(envelopeOf(emptyArrays.input));

            actions.validateAction(action.structured);

        } catch (error) {

            thrown = error;

        }

        assert.ok(thrown);
        assert.ok(
            thrown.message.startsWith(emptyArrays.expected.validate_throws_prefix)
        );

    });


    await test("RT-16: a registered-agent delegation with populated persona/skills/tools self-heals", async () => {

        const action = actions.readModelAction(envelopeOf({
            version: "1.0",
            tool_calls: null,
            delegations: [
                {
                    id: "a1",
                    agent: "code_analysis",
                    persona: "Code reviewer",
                    skills: ["qa-engineer"],
                    tools: ["fs_read"],
                    task: "Analyze X",
                    depends_on: []
                }
            ],
            response: null,
            data: null,
            error: null,
            action: "delegate",
            performed: null
        }));

        const delegation = action.structured.delegations[0];

        assert.equal(delegation.agent, "code_analysis");
        assert.equal(delegation.persona, null, "the registry defines the persona");
        assert.equal(delegation.skills, null, "the registry defines the skills");
        assert.equal(delegation.tools, null, "the registry defines the tools");
        assert.equal(delegation.task, "Analyze X");

        /* the healed delegation validates without spending a retry */
        actions.validateAction(action.structured);
    });


    await test("review #18: an unregistered agent name keeps persona, skills and tools for the validator", async () => {

        const structured = {
            version: "1.0",
            tool_calls: null,
            delegations: [
                {
                    id: "a3",
                    agent: "code_analysys",
                    persona: "Code reviewer",
                    skills: ["qa-engineer"],
                    tools: ["fs_read"],
                    task: "Analyze X",
                    depends_on: []
                }
            ],
            response: null,
            data: null,
            error: null,
            action: "delegate",
            performed: null
        };

        /* the repair leaves the fields alone, so the validator reports the
           real problem instead of a healed delegation to an unknown agent */
        assert.throws(
            () => actions.readModelAction(envelopeOf(structured)),
            /either a registered agent or an ad-hoc persona/
        );

        const { repairStructuredAction } = require(path.join(REPO, "agent", "actions", "ResponseRepair"));
        const repaired = repairStructuredAction(JSON.parse(JSON.stringify(structured)));
        const delegation = (repaired.action || repaired).delegations[0];

        assert.equal(delegation.persona, "Code reviewer");
        assert.deepEqual(delegation.skills, ["qa-engineer"]);
        assert.deepEqual(delegation.tools, ["fs_read"]);
    });


    await test("RT-16: an ad-hoc delegation keeps its persona, skills and tools", async () => {

        const action = actions.readModelAction(envelopeOf({
            version: "1.0",
            tool_calls: null,
            delegations: [
                {
                    id: "a2",
                    agent: null,
                    persona: "Code reviewer",
                    skills: ["qa-engineer"],
                    tools: ["fs_read"],
                    task: "Analyze X",
                    depends_on: []
                }
            ],
            response: null,
            data: null,
            error: null,
            action: "delegate",
            performed: null
        }));

        const delegation = action.structured.delegations[0];

        assert.equal(delegation.persona, "Code reviewer");
        assert.deepEqual(delegation.skills, ["qa-engineer"]);
        assert.deepEqual(delegation.tools, ["fs_read"]);

        actions.validateAction(action.structured);
    });


    await test("truncated answers keep TRUNCATED_RESPONSE and response_diagnostics", async () => {

        const partial =
            '{"action":"tool_call","tool_calls":[{"id":"write_test",' +
            '"name":"fs_write","arguments":{"path":"test.ts","content":"import';

        let thrown = null;

        try {

            actions.readModelAction({
                choices: [
                    {
                        finish_reason: "length",
                        message: {
                            role: "assistant",
                            content: partial
                        }
                    }
                ],
                usage: { completion_tokens: 2048 }
            });

        } catch (error) {

            thrown = error;

        }

        assert.ok(thrown);
        assert.equal(thrown.code, "TRUNCATED_RESPONSE");
        assert.equal(thrown.details.truncated, true);
        assert.equal(thrown.details.finish_reason, "length");
        assert.equal(thrown.details.detected_action, "tool_call");
        assert.equal(thrown.details.tool, "fs_write");

        const notice =
            actions.malformedNoticeMessage(thrown, 1, 2);

        const body = JSON.parse(notice.content);

        assert.equal(body.notice, "malformed_response");
        assert.equal(body.error.code, "TRUNCATED_RESPONSE");
        assert.deepEqual(
            body.response_diagnostics,
            {
                finish_reason: "length",
                completion_tokens: 2048,
                output_chars: thrown.details.output_chars
            }
        );
        assert.equal(body.correction_attempt.maximum_attempts, 3);
        assert.equal(body.correction_attempt.attempts_left, 2);

    });


    await test("strict and non-strict response_format stay distinct; AGENT_SCHEMA is process-fixed", async () => {

        assert.equal(settings.get("AGENT_SCHEMA"), "default");
        assert.equal(settings.definitionOf("AGENT_SCHEMA").fixed, true);
        assert.deepEqual(
            settings.definitionOf("AGENT_SCHEMA").values,
            ["default", "strict"]
        );

        const relaxedSchema =
            require(path.join(REPO, "agent", "schema", "response_format.json"));
        const strictSchema =
            require(path.join(REPO, "agent", "schema", "response_format.strict.json"));

        assert.equal(relaxedSchema.json_schema.strict, false);
        assert.equal(strictSchema.json_schema.strict, true);

        const strictArguments =
            strictSchema.json_schema.schema.properties
                .tool_calls.anyOf[0].items.properties.arguments;

        assert.equal(strictArguments.type, "string");

        const examples = actions.canonicalActionExamples();

        assert.equal(
            typeof examples.tool_call.tool_calls[0].arguments,
            "object"
        );

        const schemaHint =
            actions.compactToolParameterSchema("fs_read");

        assert.equal(schemaHint.arguments_must_be, "one JSON object");

        const invalid = {
            version: "1.0",
            action: "tool_call",
            tool_calls: [
                {
                    id: "c1",
                    name: "fs_read",
                    arguments: ["not", "an", "object"],
                    depends_on: []
                }
            ],
            delegations: null,
            response: null,
            data: null,
            error: null,
            performed: null
        };

        let message = "";

        try {

            actions.validateAction(invalid);

        } catch (error) {

            message = error.message;

        }

        assert.match(message, /must be one JSON object/);
        assert.equal(/encoded as a string/.test(message), false);

        const validatorSource =
            fs.readFileSync(
                path.join(REPO, "agent", "actions", "ActionValidator.js"),
                "utf8"
            );

        assert.match(
            validatorSource,
            /AGENT_SCHEMA\"\) === \"strict\"[\s\S]*encoded as a string/
        );

        const repairSource =
            fs.readFileSync(
                path.join(REPO, "agent", "actions", "ActionCorrection.js"),
                "utf8"
            );

        assert.match(
            repairSource,
            /AGENT_SCHEMA\"\) === \"strict\"[\s\S]*one JSON object encoded as a string/
        );

    });


    await test("fenced JSON unwraps and native argument salvage still drops undeclared keys", async () => {

        const fenced = actions.parseStructuredResponse(
            envelopeOf(
                "```json\n" +
                JSON.stringify({
                    version: "1.0",
                    action: "final",
                    tool_calls: null,
                    delegations: null,
                    response: { type: "text", content: "ok" },
                    data: null,
                    error: null,
                    performed: null
                }) +
                "\n```"
            )
        );

        assert.equal(fenced.source, "structured_content");
        assert.equal(fenced.structured.action, "final");

        const salvaged =
            actions.adaptNativeToolCalls({
                role: "assistant",
                content: null,
                tool_calls: [
                    {
                        id: "call_1",
                        type: "function",
                        function: {
                            name: "fs_write",
                            arguments:
                                '{"path":"PROJECT_STATUS.md","content":"# hello\\n","mode":"overwrite","created":false,"bytes_written":5998},"name":"fs_write"}'
                        }
                    }
                ]
            });

        assert.deepEqual(
            salvaged.tool_calls[0].arguments,
            {
                path: "PROJECT_STATUS.md",
                content: "# hello\n",
                mode: "overwrite"
            }
        );

    });


    await test("registered-agent delegation canonicalizes padded registered names", async () => {

        actions.bind({ isRegisteredAgent: name => name === "code_analysis" });

        const action = {
            version: "1.0",
            action: "delegate",
            tool_calls: null,
            delegations: [{
                id: "registered-agent-trimmed-name",
                agent: " code_analysis ",
                persona: "",
                task: "Analyze the module",
                depends_on: []
            }],
            response: null,
            data: null,
            error: null,
            performed: null
        };

        const parsed = actions.readModelAction(envelopeOf(action));
        assert.equal(parsed.structured.delegations[0].agent, "code_analysis");
        assert.equal(parsed.structured.delegations[0].persona, null);
        assert.equal(parsed.structured.delegations[0].skills, null);
        assert.equal(parsed.structured.delegations[0].tools, null);
        assert.deepStrictEqual(
            JSON.parse(parsed.message.content).delegations[0],
            parsed.structured.delegations[0],
            "the assistant message must persist the same normalized delegation that was executed"
        );

    });


    await test("registered-agent delegation drops conflicting persona, skills and tools with a warning", async () => {

        const emitted = [];
        const logged = [];

        actions.bind({
            isRegisteredAgent: name => name === "code_analysis",
            events: {
                emit: (name, payload) => emitted.push({ name, payload })
            },
            logLine: (...args) => logged.push(args)
        });

        const action = {
            version: "1.0",
            action: "delegate",
            tool_calls: null,
            delegations: [{
                id: "registered-agent-repair",
                agent: "code_analysis",
                persona: "Unexpected persona",
                skills: ["extra-skill"],
                tools: ["fs_write"],
                task: "Analyze the module",
                depends_on: []
            }],
            response: null,
            data: null,
            error: null,
            performed: null
        };

        assert.doesNotThrow(() => actions.validateAction(action));
        assert.deepStrictEqual(
            {
                persona: action.delegations[0].persona,
                skills: action.delegations[0].skills,
                tools: action.delegations[0].tools
            },
            { persona: null, skills: null, tools: null }
        );

        const repair = emitted.find(item =>
            item.name === "response:repaired" &&
            item.payload.repair === "registered_agent_delegation"
        );

        assert.ok(repair, "normalization must emit a repair event");
        assert.deepStrictEqual(repair.payload.dropped_fields, ["persona", "skills", "tools"]);
        assert.match(logged[0][1], /Normalized registered-agent delegation/);

    });


    await test("registered-agent delegation defaults omitted override fields to null", async () => {

        const action = {
            version: "1.0",
            action: "delegate",
            tool_calls: null,
            delegations: [{
                id: "registered-agent-defaults",
                agent: "code_analysis",
                task: "Analyze the module",
                depends_on: []
            }],
            response: null,
            data: null,
            error: null,
            performed: null
        };

        assert.doesNotThrow(() => actions.validateAction(action));
        assert.deepStrictEqual(
            {
                persona: action.delegations[0].persona,
                skills: action.delegations[0].skills,
                tools: action.delegations[0].tools
            },
            { persona: null, skills: null, tools: null }
        );

    });


    await test("native final_answer function calls become validated final actions", async () => {

        const adapted = actions.adaptNativeToolCalls({
            role: "assistant",
            content: null,
            tool_calls: [{
                id: "call_final_1",
                type: "function",
                function: {
                    name: "final_answer",
                    arguments: JSON.stringify({ type: "markdown", content: "Task completed." })
                }
            }]
        });

        assert.equal(adapted.action, "final");
        assert.deepStrictEqual(adapted.response, { type: "markdown", content: "Task completed." });
        assert.equal(adapted.tool_calls, null);
        assert.doesNotThrow(() => actions.validateAction(adapted));

        assert.throws(() => actions.adaptNativeToolCalls({
            role: "assistant",
            content: null,
            tool_calls: [
                {
                    id: "call_final_2",
                    type: "function",
                    function: {
                        name: "final_answer",
                        arguments: JSON.stringify({ type: "text", content: "Done." })
                    }
                },
                {
                    id: "call_tool_1",
                    type: "function",
                    function: {
                        name: "fs_read",
                        arguments: JSON.stringify({ path: "README.md" })
                    }
                }
            ]
        }), /final_answer must be the only native tool call/);

    });


    await test("the actions kit has no require cycle back to agent.js", async () => {

        const source = fs.readFileSync(
            path.join(REPO, "agent", "actions", "index.js"),
            "utf8"
        );

        assert.equal(
            /require\(["']\.\.\/agent["']\)/.test(source),
            false
        );

        const dir = path.join(REPO, "agent", "actions");

        for (const name of fs.readdirSync(dir)) {

            if (!name.endsWith(".js")) {
                continue;
            }

            const body = fs.readFileSync(path.join(dir, name), "utf8");

            assert.equal(
                /require\(["']\.\.\/agent(?:\.js)?["']\)/.test(body),
                false,
                `${name} requires agent.js`
            );

        }

        assert.equal(typeof actions.bind, "function");
        assert.equal(typeof actions.parseStructuredResponse, "function");

    });


    const failed = results.filter(item => !item.ok);

    console.log(`\n${results.length - failed.length}/${results.length} passed`);

    await removeTempDirs(runtime, WORKSPACE);

    process.exit(failed.length === 0 ? 0 : 1);

}


main().catch(error => {

    console.error(error);
    process.exit(1);

});
