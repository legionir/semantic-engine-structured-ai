"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const code = name => ({ code: `OS_CREATOR_${name}` });

function checkCreatorSessions({ linux, fixture, listed, app, widget, actorA, actorB, creatorPortability, creatorInstalledBackup, trustedCreatorSession }) {
    function sessionWorkspace(f) {
        const a = Object.freeze({}), b = Object.freeze({});
        const sessions = new Map([[a, { subject: actorA, expiresAtMs: 3001 }], [b, { subject: actorB, expiresAtMs: 3001 }]]);
        let switchOwner = false, requestReads = 0, now = 3000;
        const identity = trustedCreatorSession({ issuer: "fixture-session-adapter", audience: "agent-os-creators:session-fixture", now: () => now,
            resolve: context => switchOwner && context === a && ++requestReads === 2 ? sessions.get(b) : sessions.get(context) });
        const assignments = f.bindings.map((row, index) => ({ ...row, realm: identity.realm, owner: identity.authenticate(index ? b : a) }));
        const installed = creatorInstalledBackup({ directory: f.cfg.directory, identity, bindings: assignments });
        const directory = fs.mkdtempSync(path.join(f.root, "isolated-session-drafts-"));
        const drafts = creatorPortability({ directory, identity });
        return { a, b, sessions, identity, installed, drafts, directory,
            advance: () => { now++; }, rebindDuringOperation: () => { switchOwner = true; requestReads = 0; }, steady: () => { switchOwner = false; } };
    }

    test("opaque server-side session adapter supports installed selection and reviewed restore to independent drafts", linux, async t => {
        const f = fixture(t), service = sessionWorkspace(f);
        const { a, b, identity, installed, drafts } = service;
        const catalog = fs.readFileSync(f.catalogFile);
        assert.deepEqual(await installed.list(a), [listed(app)]);
        assert.deepEqual(await installed.list(b), [listed(widget)]);
        for (const unverified of [{ subject: actorA, expiresAtMs: 3001 }, "fixture-console-admin", f.a]) {
            await assert.rejects(installed.list(unverified), code("AUTH"));
            await assert.rejects(drafts.list(unverified), code("AUTH"));
        }
        assert.throws(() => creatorPortability({ directory: service.directory, identity: { ...identity } }), TypeError);
        assert.throws(() => creatorPortability({ ...f.cfg, directory: service.directory, identity }), TypeError);
        assert.throws(() => creatorInstalledBackup({ directory: f.cfg.directory, identity, assignment: {} }), /pinned-key/);
        const prepared = await installed.previewExport(a, app.id, app.version);
        await assert.rejects(installed.exportBackup(b, app.id, app.version, prepared.reviewId), code("NOT_FOUND"));
        const backup = await installed.exportBackup(a, app.id, app.version, prepared.reviewId);
        const targetId = "recipient.private-copy";
        const restore = await drafts.previewRestore(b, backup, targetId);
        await assert.rejects(drafts.restoreDraft(a, backup, restore.reviewId, targetId), code("REVIEW"));
        const copied = await drafts.restoreDraft(b, backup, restore.reviewId, targetId);
        await assert.rejects(drafts.restoreDraft(b, backup, restore.reviewId, targetId), code("REVIEW"));
        assert.deepEqual(await drafts.list(a), []);
        assert.deepEqual(await drafts.list(b), [copied]);
        assert.equal(copied.id, targetId);
        assert.equal(copied.state, "private-draft");
        service.sessions.delete(a);
        await assert.rejects(installed.list(a), code("AUTH"));
        service.advance();
        await assert.rejects(drafts.list(b), code("AUTH"));
        assert.deepEqual(fs.readFileSync(f.catalogFile), catalog);
    });

    test("a session that changes verified creator during an operation does not disclose or write to either owner", linux, async t => {
        const f = fixture(t), service = sessionWorkspace(f);
        const { a, b, installed, drafts, directory } = service;
        const preview = await installed.previewExport(a, app.id, app.version);
        const bytes = await installed.exportBackup(a, app.id, app.version, preview.reviewId);
        const restore = await drafts.previewRestore(a, bytes);
        service.rebindDuringOperation();
        await assert.rejects(installed.list(a), code("AUTH"));
        service.rebindDuringOperation();
        await assert.rejects(drafts.restoreDraft(a, bytes, restore.reviewId), code("AUTH"));
        service.steady();
        assert.deepEqual(await drafts.list(a), []);
        assert.deepEqual(await drafts.list(b), []);
        assert.deepEqual(fs.readdirSync(directory), []);
    });
}

module.exports = { checkCreatorSessions };
