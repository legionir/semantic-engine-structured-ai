"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

function checkAuthoringWalkthrough({ cli, root, store, cwd, env, catalog }) {
    const runbook = fs.readFileSync(path.resolve(__dirname, "../../../docs/agent-os/first-static-package.md"), "utf8");
    // Only the documented JSON payload is data for the fixture. The runbook's
    // shell examples are not evaluated; use explicit fixed command arguments.
    const snippets = [...runbook.matchAll(/^```json\n([\s\S]+?)\n```$/gm)];
    assert.equal(snippets.length, 1);
    const card = JSON.parse(snippets[0][1]);
    assert.equal(card.id, "sample.first-static-card");
    assert.deepEqual(card.capabilities, []);
    assert.deepEqual(card.dependencies, []);
    const manifest = path.join(root, "from blank manifest.json");
    const invalid = path.join(root, "wrong version manifest.json");
    fs.writeFileSync(manifest, snippets[0][1] + "\n", { mode: 0o600 });
    fs.writeFileSync(invalid, JSON.stringify({ ...card, version: "not a release version" }), { mode: 0o600 });
    const refuse = spawnSync(process.execPath, [cli, store, "validate", invalid], { cwd, env, timeout: 8000, encoding: "utf8", windowsHide: true });
    assert.ifError(refuse.error);
    assert.equal(refuse.status, 1);
    assert.equal(refuse.stdout, "");
    assert.match(refuse.stderr, /^OS_/);
    assert.deepEqual(catalog("validate", manifest), { valid: true });
    assert.deepEqual(fs.readdirSync(store), [], "validation, even when refused, never writes a store");

    const queued = ["queue-validation", manifest, "--hold-for-review", "true", "--request-id", "first-static-card-v1"];
    const { taskId } = catalog(...queued);
    assert.deepEqual(catalog(...queued), { taskId });
    const waiting = catalog("report", taskId);
    assert.equal(waiting.phase, "review-required");
    assert.equal(waiting.attempt, null);
    assert.equal(catalog("work-once"), null, "the held fixture is not claimed by an ordinary check");
    assert.deepEqual(catalog("trace", taskId).attempts, []);
    assert.equal(fs.existsSync(path.join(store, "catalog.json")), false);
    assert.deepEqual(catalog("approve-review", taskId), { changed: true });
    assert.deepEqual(catalog("work-once"), { taskId, accepted: true });
    const completed = catalog("report", taskId), trace = catalog("trace", taskId);
    assert.equal(completed.packageId, card.id);
    assert.equal(completed.result, "manifest-valid");
    assert.equal(completed.phase, "complete");
    assert.equal(completed.review.decision, "approved");
    assert.deepEqual(completed.changedFiles, []);
    assert.equal(trace.taskId, taskId);
    assert.equal(trace.attempts.length, 1);
    assert.equal(trace.attempts[0].attemptId, completed.attempt.id);
    assert.ok(trace.attempts[0].checkpointRecorded);
    assert.equal(fs.existsSync(path.join(store, "catalog.json")), false, "validation does not register the card");
    assert.deepEqual(catalog("register", manifest), { result: "registered" });
    const after = fs.readFileSync(path.join(store, "catalog.json"));
    assert.deepEqual(catalog("register", manifest), { result: "unchanged" });
    assert.deepEqual(fs.readFileSync(path.join(store, "catalog.json")), after);
    assert.deepEqual(catalog("status"), [{ id: card.id, scope: card.scope, version: card.version, type: card.type,
        previousVersion: null, serviceGrant: null, status: "installed" }]);
    const current = () => catalog("registry", "--scope", "system", "--q", card.id).packages[0];
    const enabled = current();
    assert.equal(enabled.status, "installed");
    assert.deepEqual(catalog("disable", manifest, "--expect-lifecycle", enabled.lifecycleEventId), { result: "disabled" });
    const paused = current();
    assert.equal(paused.status, "disabled");
    assert.notEqual(paused.lifecycleEventId, enabled.lifecycleEventId);
    const disabledBytes = fs.readFileSync(path.join(store, "catalog.json"));
    assert.deepEqual(catalog("disable", manifest, "--expect-lifecycle", enabled.lifecycleEventId), { result: "unchanged" });
    assert.deepEqual(fs.readFileSync(path.join(store, "catalog.json")), disabledBytes);
    assert.deepEqual(catalog("enable", manifest, "--expect-lifecycle", paused.lifecycleEventId), { result: "enabled" });
    assert.equal(current().status, "installed");
    const replacement = path.join(root, "new static card manifest.json");
    const update = { ...card, version: "2.0.0", view: { ...card.view, body: "Reviewed static replacement" } };
    fs.writeFileSync(replacement, JSON.stringify(update), { mode: 0o600 });
    const baseRevision = current().lifecycleEventId;
    assert.deepEqual(catalog("register", replacement, "--expect-lifecycle", baseRevision), { result: "updated" });
    const published = fs.readFileSync(path.join(store, "catalog.json"));
    assert.deepEqual(catalog("register", replacement, "--expect-lifecycle", baseRevision), { result: "unchanged" });
    assert.deepEqual(fs.readFileSync(path.join(store, "catalog.json")), published);
    const reviewedUpdate = current();
    assert.equal(reviewedUpdate.version, update.version);
    const reviewedRollback = catalog("preview-rollback", replacement);
    assert.equal(reviewedRollback.lifecycleEventId, reviewedUpdate.lifecycleEventId);
    assert.equal(reviewedRollback.previous.version, card.version);
    assert.equal(reviewedRollback.previous.renderer, "text-card");
    assert.deepEqual(fs.readFileSync(path.join(store, "catalog.json")), published, "a rollback preview does not write");
    assert.deepEqual(catalog("rollback", replacement, "--expect-review", reviewedRollback.reviewSha256), { result: card });
    assert.equal(current().version, card.version);
    console.log("From a blank manifest: checked documented JSON, reviewed validation, exact proof, static registration, guarded updates, reviewed rollback and state changes without grants.");
    return { card, taskId };
}

module.exports = { checkAuthoringWalkthrough };
