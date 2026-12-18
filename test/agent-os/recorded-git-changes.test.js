"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { recordedFixture, repositoryState, token, limited, a, b, nested, sameRun, secondRun, unfinished, recorded } = require("./fixtures/recorded-git");

test("the admin snapshot GET recorded mode requires an exact independent repository and cannot read the live tree", { timeout: 15000 }, async t => {
    const { app, first, other, close } = await recordedFixture();
    t.after(close);
    const before = [repositoryState(first), repositoryState(other)];
    const call = (tail, access = token) => fetch(`${app.base}/api/snapshots${tail}`, { headers: { authorization: `Bearer ${access}` } });
    for (const tail of [`?recordedOnly=1`, `?projectId=${a}&projectId=${b}${recorded}`, `?projectId=${a}&recordedOnly=0`])
        assert.equal((await call(tail)).status, 400);
    const listed = await call(`?projectId=${a}${recorded}`);
    const result = await listed.json();
    assert.equal(listed.status, 200);
    assert.ok(!Object.hasOwn(result, "root"));
    assert.deepEqual(result.runs.map(row => row.run_id).sort(), [sameRun, secondRun].sort());
    assert.equal((await call(`/${unfinished}?projectId=${a}${recorded}`)).status, 409);
    assert.equal((await call(`/${secondRun}?projectId=${b}${recorded}`)).status, 404);
    assert.equal((await call(`?projectId=${nested}${recorded}`)).status, 409);
    assert.equal((await call(`?projectId=${a}${recorded}`, limited)).status, 403);
    for (const [id, marker, sibling] of [[a, "Logbook", "Calendar"], [b, "Calendar", "Logbook"]]) {
        const response = await call(`/${sameRun}?projectId=${id}${recorded}`);
        assert.equal(response.status, 200);
        const changed = await response.json();
        assert.equal(changed.run_id, sameRun);
        assert.ok(changed.finished && changed.before && changed.after);
        assert.ok(changed.patch.includes(`Recorded ${marker} change`));
        assert.ok(!changed.patch.includes(`Recorded ${sibling} change`) && !changed.patch.includes("Unrecorded live"));
    }
    assert.deepEqual([repositoryState(first), repositoryState(other)], before);
});

test("a reviewed read refuses a new completed snapshot under the same run ID until the current pair is selected", { timeout: 15000 }, async t => {
    const { app, first, close } = await recordedFixture();
    t.after(close);
    const { capture } = require("../../agent/runtime/RunSnapshots");
    const { writeFileSync } = require("node:fs");
    const { join } = require("node:path");
    const call = (tail, access = token) => fetch(`${app.base}/api/snapshots${tail}`, { headers: { authorization: `Bearer ${access}` } });
    const list = async () => (await (await call(`?projectId=${a}${recorded}`)).json()).runs.find(row => row.run_id === sameRun);
    const detail = (projectId, pair, mode = recorded) => `/${sameRun}?projectId=${projectId}${mode}&expected_before=${pair.before}&expected_after=${pair.after}`;
    const prior = await list();
    assert.equal((await call(detail(a, prior))).status, 200);
    assert.equal((await call(detail(a, prior), limited)).status, 403);
    assert.equal((await call(detail(a, prior, ""))).status, 400);
    assert.equal((await call(`/${sameRun}?projectId=${a}${recorded}&expected_before=${prior.before}`)).status, 400);
    assert.equal((await call(detail(a, { ...prior, before: "fixture-not-a-commit" }))).status, 400);
    assert.equal((await call(detail(b, prior))).status, 409);
    writeFileSync(join(first, "shared.txt"), "Updated recorded Logbook fixture\n");
    await capture(first, sameRun, "after");
    const afterCapture = repositoryState(first);
    const stale = await call(detail(a, prior));
    assert.equal(stale.status, 409);
    const refusal = await stale.json();
    assert.equal(refusal.code, "SNAPSHOT_REVIEW_CHANGED");
    assert.equal(refusal.patch, undefined);
    assert.doesNotMatch(JSON.stringify(refusal), /Updated recorded Logbook fixture/);
    const current = await list();
    assert.equal(current.before, prior.before);
    assert.notEqual(current.after, prior.after);
    const confirmed = await call(detail(a, current));
    assert.equal(confirmed.status, 200);
    const diff = await confirmed.json();
    assert.equal(diff.after, current.after);
    assert.match(diff.patch, /Updated recorded Logbook fixture/);
    assert.deepEqual(repositoryState(first), afterCapture, "reads do not create objects, change refs or edit files");
});
