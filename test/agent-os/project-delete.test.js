"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const revision = "ab".repeat(32);
const app = import("../../web/public/app/files-delete.js");

function fixture() {
    const entry = { path: "Planning/agenda.txt", type: "file", mtime_ms: 123, deletionRevision: revision };
    const files = { projectId: "prj-logbook", listing: { path: "Planning", entries: [entry] }, open: null };
    const calls = [];
    const hook = { files: () => files, active: () => true, isDirty: target => target.open?.draft !== target.open?.content,
        changed: () => {}, refresh: () => {}, projectName: () => "Logbook", closeEditor: () => {} };
    const send = async (url, options) => { calls.push([url, options]); return { ok: true }; };
    return { files, entry, calls, hook, send };
}

test("confirmation names the exact project and preserves the bound path and observed listing", async () => {
    const { projectDelete } = await app;
    const { entry, calls, hook, send } = fixture();
    const action = projectDelete(entry, hook, {
        confirm: async (message, options) => {
            assert.match(message, /Permanently delete file Planning\/agenda\.txt from project Logbook \(prj-logbook\)/);
            assert.match(message, /does not move files to Trash/);
            assert.equal(options.failClosed, true);
            assert.equal(options.confirmLabel, "Permanently delete");
            return true;
        }, send
    });
    assert.equal(await action(), true);
    assert.deepEqual(calls, [[`/api/files?projectId=prj-logbook&path=Planning%2Fagenda.txt&expected_mtime_ms=123&expected_type=file&expected_delete_revision=${revision}`, {
        method: "DELETE", redirect: "error"
    }]]);
});

test("no write on cancellation, a project/listing change, unavailable confirmation UI or an affected dirty draft", async () => {
    const { projectDelete } = await app;
    for (const alter of [() => false, files => { files.projectId = "prj-other"; return true; }, files => {
        files.listing = { ...files.listing }; return true;
    }]) {
        const { files, entry, calls, hook, send } = fixture();
        assert.equal(await projectDelete(entry, hook, { confirm: async () => alter(files), send })(), false);
        assert.deepEqual(calls, []);
    }
    const { files, entry, calls, hook, send } = fixture();
    assert.equal(await projectDelete(entry, hook, { send })(), false, "no confirmation controls exist in this non-browser fixture");
    files.open = { path: entry.path, content: "Stored", draft: "Keep this" };
    assert.equal(await projectDelete(entry, hook, { confirm: async () => true, send })(), false);
    assert.deepEqual(calls, []);
    assert.equal(files.open.draft, "Keep this");
});


test("a cached listing without a verified deletion revision is refused before confirmation", async () => {
    const { projectDelete } = await app;
    const { files, entry, calls, hook, send } = fixture();
    delete entry.deletionRevision;
    const action = projectDelete(entry, hook, { confirm: async () => assert.fail("must refresh before asking"), send });
    assert.equal(await action(), false);
    assert.match(files.error, /Refresh/);
    assert.deepEqual(calls, []);
});
