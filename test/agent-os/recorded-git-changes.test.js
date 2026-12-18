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
