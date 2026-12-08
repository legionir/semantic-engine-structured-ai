"use strict";

/*
|--------------------------------------------------------------------------
| Usage: "This conversation" and cancelled requests (M5-5)
|--------------------------------------------------------------------------
|
| - A request the user stopped (outcome "aborted") is kept as cancelled,
|   never failed; an older line that stored it as failed still counts as
|   cancelled. Every grouping carries both counts.
| - ?turn_ids=a,b keeps only the requests of those turns (the turns of
|   the conversation on screen); it is capped and de-duplicated.
|--------------------------------------------------------------------------
*/

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), "usage-conversation-"));
process.env.STRUCTURED_AI_DATA_HOME = path.join(HOME, "home");

const REPO = path.resolve(__dirname, "..", "..");
const UsageRepository = require(path.join(REPO, "agent", "persistence", "UsageRepository.js"));
const { isCancelled } = require(path.join(REPO, "agent", "persistence", "UsageSummary.js"));

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

const end = extra => UsageRepository.recordOf({ type: "request:end", at: Date.now(), agent: "main_agent", model: "m", ...extra });


test("an aborted request is cancelled, not failed; a provider error is failed", () => {

    const cancelled = end({ outcome: "aborted" });
    assert.equal(cancelled.cancelled, true);
    assert.ok(!cancelled.failed, "a Stop is not a failure");

    const failed = end({ outcome: "http 429" });
    assert.equal(failed.failed, true);
    assert.ok(!failed.cancelled);

    assert.equal(isCancelled({ failed: true, outcome: "aborted" }), true, "an older line kept as failed + aborted");
    assert.equal(isCancelled({ failed: true, outcome: "failed" }), false);
});


test("summary totals and groups count failed and cancelled apart", () => {

    const records = [
        end({ outcome: "answered", prompt_tokens: 10, completion_tokens: 2 }),
        end({ outcome: "aborted" }),
        { ...end({ outcome: "http 500" }), outcome: "aborted" }, /* an older failed + aborted line */
        end({ outcome: "http 500" }),
        end({ outcome: "failed", agent: "implementation" })
    ];

    const summary = UsageRepository.summarize(records);

    assert.equal(summary.totals.requests, 5);
    assert.equal(summary.totals.cancelled, 2);
    assert.equal(summary.totals.failed, 2);

    const main = summary.by_agent.find(group => group.agent === "main_agent");
    assert.equal(main.cancelled, 2);
    assert.equal(main.failed, 1);
    assert.equal(summary.by_day[0].cancelled, 2);
});


test("queryOptions reads turn_ids: trimmed, de-duplicated, capped", () => {

    const params = new URLSearchParams({ since: "5", turn_ids: " turn-1 ,turn-2,,turn-1" });
    assert.deepEqual(UsageRepository.queryOptions(params).turnIds, ["turn-1", "turn-2"]);
    assert.ok(!("turnIds" in UsageRepository.queryOptions(new URLSearchParams({ since: "5" }))));

    const many = Array.from({ length: UsageRepository.LIMITS.maxTurnIds + 50 }, (_, index) => `t-${index}`).join(",");
    assert.equal(UsageRepository.queryOptions(new URLSearchParams({ turn_ids: many })).turnIds.length, UsageRepository.LIMITS.maxTurnIds);
});


test("read({ turnIds }) keeps only the requests of the conversation's turns", async () => {

    const root = fs.mkdtempSync(path.join(HOME, "root-"));
    const day = new Date().toISOString().slice(0, 10);
    const now = Date.now();
    const lines = [
        { at: now - 3, turn_id: "turn-a", run_id: "r1", agent: "main_agent", prompt_tokens: 10, completion_tokens: 1 },
        { at: now - 2, turn_id: "turn-b", run_id: "r2", agent: "main_agent", cancelled: true, outcome: "aborted", prompt_tokens: 0, completion_tokens: 0 },
        { at: now - 1, turn_id: "turn-other", run_id: "r3", agent: "main_agent", prompt_tokens: 99, completion_tokens: 9 }
    ];

    fs.mkdirSync(path.join(root, "usage"), { recursive: true });
    fs.writeFileSync(path.join(root, "usage", `${day}.jsonl`), lines.map(line => JSON.stringify(line)).join("\n") + "\n");

    const all = UsageRepository.read({ roots: [root], since: now - 60000 });
    assert.equal(all.totals.requests, 3);

    const conversation = UsageRepository.read({ roots: [root], since: now - 60000, turnIds: ["turn-a", "turn-b"] });
    assert.equal(conversation.totals.requests, 2);
    assert.equal(conversation.totals.prompt_tokens, 10);
    assert.equal(conversation.totals.cancelled, 1);
    assert.deepEqual(conversation.records.map(record => record.turn_id), ["turn-b", "turn-a"]);

    const none = UsageRepository.read({ roots: [root], since: now - 60000, turnIds: ["none"] });
    assert.equal(none.totals.requests, 0, "a conversation with no turn yet has no request");
});


(async () => {
    let failed = 0;
    for (const { name, fn } of tests) {
        try {
            await fn();
            console.log(`  ok   ${name}`);
        } catch (error) {
            failed++;
            console.log(`  FAIL ${name}\n       ${error.stack}`);
        }
    }
    fs.rmSync(HOME, { recursive: true, force: true });
    console.log(`\n${tests.length - failed}/${tests.length} passed`);
    process.exit(failed ? 1 : 0);
})();
