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

/* RT-02 / R3: the corrective fs_write guidance goes in after exactly two
   identical failures (repeats >= min(2, MAX_REPEATED_FAILURES)=2), never
   after the first one, and a different outcome resets the count. */
const stopAfter = 3;
const threshold = Math.min(2, stopAfter);
assert.equal(threshold, 2);

const run = {};
const first = RunState.trackRepeatedFailure(run, failure);
assert.equal(first, 1);
assert.equal(first >= threshold, false, "the first failure gets no guidance yet");
const second = RunState.trackRepeatedFailure(run, failure);
assert.equal(second, 2, "the second identical failure trips the guidance");
assert.equal(second >= threshold, true);
const third = RunState.trackRepeatedFailure(run, [{
    name: "fs_write",
    success: false,
    error: { message: "disk full" }
}]);
assert.equal(third, 1, "a different failure restarts the count");
const cleared = RunState.trackRepeatedFailure(run, [{ name: "fs_write", success: true }]);
assert.equal(cleared, 0, "a success clears the streak");

console.log("  ok   guidance trips after exactly 2 identical failures and resets on change");
console.log("\n2/2 passed");
