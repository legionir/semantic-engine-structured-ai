"use strict";

const assert = require("assert");
const RunState = require("../../agent/runtime/RunState");
const { usageGuide } = require("../../agent/runtime/ToolUsageGuide");


const failure = [{
    name: "fs_write",
    success: false,
    error: { message: "content is required" }
}];

const progress = {};

assert.equal(RunState.trackRepeatedFailure(progress, failure), 1);
assert.equal(RunState.trackRepeatedFailure(progress, failure), 2);

const notice = JSON.parse(
    RunState.loopNoticeMessage(progress.lastFailure, progress.repeats).content
);

assert.equal(notice.notice, "repeated_failure");
assert.match(notice.detail, /content is required/);
assert.match(notice.detail, /32 KB/);
assert.match(notice.detail, /mode "append"/);
assert.match(notice.detail, /deduplicate=true/);
assert.match(notice.detail, /partial append/);
assert.ok(notice.detail.includes("${...}"), "retry guidance must show the correct dependency-reference escape");

const editNotice = JSON.parse(
    RunState.loopNoticeMessage("fs_edit: old_text not found", 2).content
);
assert.match(editNotice.detail, /fs_edit/);
assert.match(editNotice.detail, /exact old_text/);

const patchNotice = JSON.parse(
    RunState.loopNoticeMessage("apply_patch: invalid hunk", 2).content
);
assert.match(patchNotice.detail, /apply_patch/);
assert.match(patchNotice.detail, /unified diff/);

const guide = usageGuide("fs_write");

assert.match(guide, /32 KB/);
assert.match(guide, /deduplicate=true/);

console.log("  ok   repeated fs_write failures include actionable chunk guidance");

/* Drive the real action processor with synthetic tool results. The tool
   adapter throws before touching any filesystem or process. */
async function runPublicationCheck() {
    require("../../agent/agent");
    const context = require("../../agent/runtime/engineContext");
    const previous = context.host();
    const processor = require("../../agent/runtime/ActionProcessor");
    const events = [];
    context.bind({
        ...previous,
        settings: { get: key => key === "MAX_REPEATED_FAILURES" ? 3 : key === "MAX_PARALLEL_TOOLS" ? 1 : previous.settings.get(key) },
        events: { emit: (type, body) => events.push({ type, ...body }) },
        logLine() {}, logObject() {},
        assertRunActive() {},
        POLICY_ENGINE: { enforce: async () => {} },
        enforceCrossProjectWrite: async () => {},
        toolRuntime: {
            ...previous.toolRuntime,
            hasTool: name => name === "fs_write",
            executeTool: async () => { throw new Error("synthetic repeated failure"); }
        }
    });
    const messages = [];
    const progress = { tools: 0 };
    const notices = () => messages.flatMap(message => {
        if (message.role !== "user") return [];
        const item = JSON.parse(message.content);
        return item.notice === "repeated_failure" ? [item] : [];
    });
    const one = iteration => processor.process({
        kind: "fixture", agentName: "test", scope: "test", depth: 0, iteration,
        allowedTools: new Set(["fs_write"]), message: { content: null }, messages, progress,
        action: { action: "tool_call", tool_calls: [{ id: `test-${iteration}`, name: "fs_write", arguments: { path: "note.txt", content: "hello" } }] }
    });
    try {
        await one(1);
        assert.equal(notices().length, 0);
        await one(2);
        assert.equal(notices().length, 1);
        assert.match(notices()[0].failure, /synthetic repeated failure/);
        assert.match(notices()[0].detail, /32 KB/);
        assert.equal(events.filter(event => event.type === "run:loop").length, 0);
        await one(3);
        assert.equal(notices().length, 2);
        assert.deepEqual(events.filter(event => event.type === "run:loop").map(event => [event.repeats, event.outcome]), [[3, "notice"]]);
    } finally {
        context.bind(previous);
    }
    console.log("  ok   runtime publishes repeated failure guidance at the intended boundary");
    console.log("\n2/2 passed");
}

runPublicationCheck().catch(error => { console.error(error); process.exitCode = 1; });
