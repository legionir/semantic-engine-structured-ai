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
console.log("\n1/1 passed");
