"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { review } = require("../../ci/agent-os-pack-review");
const { trackedRuntime } = require("../../ci/agent-os-pack-candidate");

const runtime = ["package.json", "bin/agent.js", "bin/agent-os.js", "bin/agent-os-catalog.js", "bin/agent-os-owner-backup.js", "bin/agent-os-project-backup.js", "bin/agent-os-portable-package.js", "agent/os/ManifestWorker.js",
    "web/public/desktop.html", "web/public/desktop/main.js", "docs/agent-os/example-card.json"];
const inventory = names => [{ name: "structured-ai", version: "0.1.0", size: 101, unpackedSize: 201,
    entryCount: names.length, files: names.map(path => ({ path, size: 1 })) }];

test("an inventory may pass the preview without claiming release readiness", () => {
    const narrow = review(inventory([...runtime, ".env.example"]));
    assert.equal(narrow.previewInventoryPass, true);
    assert.equal(narrow.candidateInventoryPass, true);
    assert.equal(narrow.releaseReview, "manual-review-required");
    const broader = review(inventory([...runtime, "test/fixture.js", "ci/check.js", ".github/workflows/test.yml"]));
    assert.equal(broader.previewInventoryPass, true);
    assert.equal(broader.candidateInventoryPass, false);
    assert.equal(broader.outsidePrivateCandidate, 3);
    assert.equal(broader.releaseReview, "blocked-by-inventory");
    assert.deepEqual(broader.developmentCounts, { test: 1, ci: 1, ".github": 1 });
});

test("missing runtime assets and sensitive-looking files are not silently accepted", () => {
    const result = review(inventory([...runtime.slice(1), ".env", "config/local.pem", "fixture/.npmrc", ".env.example"]));
    assert.deepEqual(result.missingPreviewFiles, ["package.json"]);
    assert.equal(result.privateNameCandidates, 3);
    assert.equal(result.previewInventoryPass, false);
    assert.equal(result.releaseReview, "blocked-by-inventory");
    assert.ok(!JSON.stringify(result).includes("config/local.pem"), "report counts candidates without copying path names");
});

test("an invalid, duplicated or incomplete inventory cannot produce a pass", () => {
    for (const invalid of [[], inventory([...runtime, "./bad"]), inventory([...runtime, ...runtime]), [{ ...inventory(runtime)[0], entryCount: 0 }]]) {
        assert.throws(() => review(invalid));
    }
});

test("candidate rejects unlisted development, audit, tool and generated roots", () => {
    const reviewResult = review(inventory([...runtime, "coverage/index.html", "docs/audit-evidence/artifact.png", "tools/stub-model-server.js", "web/screens.png"]));
    assert.equal(reviewResult.outsidePrivateCandidate, 4);
    assert.equal(reviewResult.previewInventoryPass, true);
    assert.equal(reviewResult.candidateInventoryPass, false);
});

test("candidate only exports regular tracked entries and refuses ambiguous case", () => {
    const source = [...runtime, ".env.example", "README.md", "web/server.js", "bin/interactive.js", "bin/backfill-eventstore.js", "bin/agent-os-config.js",
        "docs/agent-os/example-manifest.json", "docs/agent-os/example-service-card.json", "docs/agent-os/example-service.json", "docs/agent-os/package-manifest-v1-examples.json"];
    const row = (name, mode = "100644") => `${mode} blob ${"a".repeat(40)}\t${name}\0`;
    const tree = source.map(name => row(name)).join("");
    assert.deepEqual(trackedRuntime(Buffer.from(tree + row("test/development.js"))), source);
    for (const extra of [row("agent/link", "120000"), row("web/public/DESKTOP.html"), row("agent/../private")]) {
        assert.throws(() => trackedRuntime(Buffer.from(tree + extra)), /Non-portable/);
    }
});
