"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { review } = require("../../ci/agent-os-pack-review");

const runtime = ["package.json", "bin/agent.js", "bin/agent-os-catalog.js", "bin/agent-os-owner-backup.js", "agent/os/ManifestWorker.js",
    "web/public/desktop.html", "web/public/desktop/main.js", "docs/agent-os/example-card.json"];
const inventory = names => [{ name: "structured-ai", version: "0.1.0", size: 101, unpackedSize: 201,
    entryCount: names.length, files: names.map(path => ({ path, size: 1 })) }];

test("an inventory may pass the preview without claiming release readiness", () => {
    const narrow = review(inventory([...runtime, ".env.example"]));
    assert.equal(narrow.previewInventoryPass, true);
    assert.equal(narrow.releaseReview, "manual-review-required");
    const broader = review(inventory([...runtime, "test/fixture.js", "ci/check.js", ".github/workflows/test.yml"]));
    assert.equal(broader.previewInventoryPass, true);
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
