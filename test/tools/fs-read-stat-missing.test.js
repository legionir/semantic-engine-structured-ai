"use strict";

/*
|--------------------------------------------------------------------------
| Tools / fs_read + fs_stat on a missing path (RT-1) + approval order
|--------------------------------------------------------------------------
|
| RT-1: a not-yet-created file is normal while the agent scaffolds, so
| reading it reports { exists: false } instead of throwing and failing
| the run — the same contract fs_list already keeps for folders (R44).
| Existing paths keep their full result shape. And a call that cannot
| run (fs_write without content) fails in the required-arguments gate,
| before POLICY_ENGINE.enforce and before the tool itself, so it never
| burns a human approval (R1/R2).
|--------------------------------------------------------------------------
*/

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const WORKSPACE =
    fs.mkdtempSync(path.join(os.tmpdir(), "rt1-fs-read-stat-"));

process.env.WORKSPACE_ROOT = WORKSPACE;
process.env.AGENT_VERBOSE = "0";
process.env.AGENT_PRINT_FINAL = "0";
process.env.PROCESS_SANDBOX_MODE = "test";
process.env.STRUCTURED_AI_DATA_HOME =
    fs.mkdtempSync(path.join(os.tmpdir(), "rt1-state-"));

const REPO = path.resolve(__dirname, "..", "..");

const tools = require(path.join(REPO, "agent", "tools"));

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


async function main() {

    await test("fs_read on a path that was never created reports exists:false, not a failure", async () => {

        const missing = `scaffold-target-${Date.now()}.md`;

        assert.ok(
            !fs.existsSync(path.join(WORKSPACE, missing)),
            "the fixture path must not exist before the call"
        );

        const result =
            await tools.executeTool("fs_read", { path: missing });

        assert.strictEqual(result.exists, false);
        assert.strictEqual(result.path, missing);

    });

    await test("fs_stat on a missing path reports exists:false, not a failure", async () => {

        const missing = `scaffold-target-${Date.now()}.md`;

        assert.ok(
            !fs.existsSync(path.join(WORKSPACE, missing)),
            "the fixture path must not exist before the call"
        );

        const result =
            await tools.executeTool("fs_stat", { path: missing });

        assert.strictEqual(result.exists, false);
        assert.strictEqual(result.path, missing);

    });

    await test("fs_read still reads an existing file with its full shape", async () => {

        fs.writeFileSync(
            path.join(WORKSPACE, "present.txt"),
            "hello\nworld\n"
        );

        const result =
            await tools.executeTool("fs_read", { path: "present.txt" });

        assert.notStrictEqual(result.exists, false);
        assert.ok(
            result.content.includes("hello"),
            "the file content must be returned"
        );
        assert.strictEqual(result.path, "present.txt");

    });

    await test("fs_stat still stats an existing file with its full shape", async () => {

        const result =
            await tools.executeTool("fs_stat", { path: "present.txt" });

        assert.notStrictEqual(result.exists, false);
        assert.strictEqual(result.type, "file");

    });

    await test("fs_read_many reports a missing item as exists:false and still reads the present one", async () => {

        const result =
            await tools.executeTool(
                "fs_read_many",
                { paths: ["present.txt", "never-created.txt"] }
            );

        assert.strictEqual(result.requested, 2);

        const [present, missing] = result.files;

        assert.strictEqual(present.success, true);
        assert.ok(
            present.content.includes("hello"),
            "the present file must still be read"
        );

        assert.strictEqual(missing.success, true);
        assert.strictEqual(missing.exists, false);

    });

    await test("fs_write without content fails before policy and before the tool", async () => {

        /* the required-arguments gate reads the live catalogue, so the
           test binds the fs_write declaration it checks against. */
        const actionsContext =
            require(path.join(REPO, "agent", "actions", "context"));

        actionsContext.bind({
            toolsOf: () => [
                {
                    type: "function",
                    function: {
                        name: "fs_write",
                        description: "Write a file.",
                        parameters: {
                            type: "object",
                            properties: {
                                path: { type: "string" },
                                content: { type: "string" }
                            },
                            required: ["path", "content"]
                        }
                    }
                }
            ]
        });

        /* same boot recipe as test/runtime/main-write-notice.test.js */
        const engineContext =
            require(path.join(REPO, "agent", "runtime", "engineContext"));

        const { createToolGraphRunner } =
            require(path.join(REPO, "agent", "runtime", "ToolGraphRunner"));
        const graphParts =
            require(path.join(REPO, "agent", "runtime", "ToolGraphExecutor"));

        let enforceCalls = 0;
        let toolCalls = 0;

        const events = { emit() {} };

        const stubHost = {
            settings: { get: key => (key === "MAX_PARALLEL_TOOLS" ? 4 : undefined) },
            events,
            logLine() {},
            logObject() {},
            keepDeclaredArguments: (name, args) => ({ arguments: args, dropped: [] }),
            POLICY_ENGINE: {
                enforce: async () => { enforceCalls++; }
            },
            enforceCrossProjectWrite: async () => {},
            assertRunActive() {},
            currentRun: () => null,
            AgentRunContext: class {},
            effectiveProject: () => null,
            projectIdOf: () => null,
            toolRuntime: {
                executeTool: async () => {
                    toolCalls++;
                    return { path: "src/ok.js", bytes_written: 1 };
                }
            }
        };

        /* the runner path touches the engine host (scoped rules / logs),
           so it gets the same stub host the graph runs with. */
        engineContext.bind({
            settings: { get: () => undefined },
            mayDelegate: definition => definition === "delegating",
            currentPlanSummary: () => null,
            parseArguments: value => (typeof value === "string" ? JSON.parse(value) : value || {}),
            repairMarkdownPathArguments: (name, args) => ({ arguments: args, repaired_fields: [] }),
            ...stubHost
        });

        const runGraph = createToolGraphRunner({
            host: () => stubHost,
            assertToolAllowed: () => {},
            normalizeToolCalls: graphParts.normalizeToolCalls,
            describeGraph: graphParts.describeGraph,
            executeDependencyGraph: graphParts.executeDependencyGraph,
            resolveArgumentReferences: graphParts.resolveArgumentReferences,
            appendToolConversation: graphParts.appendToolConversation
        });

        const out = await runGraph(
            [{ id: "c1", name: "fs_write", arguments: { path: "src/no-content.js" } }],
            null,
            "test"
        );

        assert.strictEqual(out.length, 1);
        assert.strictEqual(out[0].success, false);
        assert.ok(out[0].error, "the failure must carry an error");
        assert.match(
            out[0].error.message || String(out[0].error),
            /Missing required argument\(s\) for "fs_write": content/,
            "the error must name the missing argument"
        );
        assert.strictEqual(
            enforceCalls,
            0,
            "policy must not run for a call that cannot run"
        );
        assert.strictEqual(
            toolCalls,
            0,
            "the tool must not run for a call that cannot run"
        );

        /* control: a complete call passes the gate and reaches policy and tool */
        const ok = await runGraph(
            [{ id: "c2", name: "fs_write", arguments: { path: "src/ok.js", content: "x" } }],
            null,
            "test"
        );

        assert.strictEqual(ok[0].success, true);
        assert.strictEqual(enforceCalls, 1);
        assert.strictEqual(toolCalls, 1);

    });

    const failed = results.filter(item => !item.ok);

    console.log(`\n${results.length - failed.length}/${results.length} passed`);

    try {
        tools.shutdown();
    } catch {
        /* ignore */
    }

    fs.rmSync(WORKSPACE, { recursive: true, force: true });

    process.exit(failed.length === 0 ? 0 : 1);

}


main().catch(error => {

    console.error(error);
    process.exit(1);

});
