"use strict";

// Accepts and exercises the actual locally extracted private starter ZIP.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { spawnSync } = require("node:child_process");

const starter = fs.realpathSync(process.argv[2]);
const tool = path.join(starter, "offline-tools/check.mjs");
const seed = path.join(starter, "catalog-repo");
const example = path.join(starter, "examples/welcome-card.package.json");
const row = JSON.parse(fs.readFileSync(path.join(starter, "examples/welcome-card.index-entry.json")));
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "agent-os-marketplace-starter-check-"));
const run = (...args) => spawnSync(process.execPath, [tool, ...args], { encoding: "utf8", timeout: 10_000 });
const read = (...args) => {
    const result = run(...args);
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
};
function refuse(pattern, ...args) {
    const result = run(...args);
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, pattern);
}
function tree(name) { const out = path.join(scratch, name); fs.cpSync(seed, out, { recursive: true }); return out; }
function write(file, data) { fs.writeFileSync(file, JSON.stringify(data, null, 2) + "\n"); }
function index(root, entries, withdrawn = []) { write(path.join(root, "catalog.json"), { schemaVersion: 1, entries, withdrawn }); }
function artifact(root, entry, input) {
    const selected = path.join(root, entry.path);
    fs.mkdirSync(path.dirname(selected), { recursive: true });
    fs.copyFileSync(input, selected);
    return selected;
}

try {
    assert.deepEqual(read("index", seed), { valid: true, listed: 0, withdrawn: 0, authorizationChecked: false, published: false });
    assert.deepEqual(read("review", row.catalogId, example).entry, row);
    refuse(/valid catalog ID/, "review", `${row.catalogId}\n`, example);
    const duplicateKey = path.join(scratch, "duplicate.json");
    fs.writeFileSync(duplicateKey, '{"schemaVersion":1,"schemaVersion":1}\n');
    refuse(/duplicate keys/, "review", row.catalogId, duplicateKey);
    const list = tree("list");
    const approved = artifact(list, row, example);
    refuse(/unindexed/, "index", list);
    index(list, [row]);
    assert.deepEqual(read("index", list, seed).changes, [{ action: "list", entry: `${row.catalogId}@${row.version}` }]);
    fs.appendFileSync(approved, "\n");
    refuse(/compact JSON/, "index", list, seed);
    fs.copyFileSync(example, approved);
    const extra = path.join(list, ".github/workflows");
    fs.mkdirSync(extra);
    refuse(/No workflows/, "index", list, seed);
    fs.rmdirSync(extra);
    fs.appendFileSync(path.join(list, "POLICY.md"), "\nDifferent governance text.\n");
    refuse(/Review governance changes separately/, "index", list, seed);
    fs.copyFileSync(path.join(seed, "POLICY.md"), path.join(list, "POLICY.md"));
    const withdrawn = tree("withdrawn");
    const tombstone = Object.fromEntries(["catalogId", "packageId", "version", "artifactSha256"].map(key => [key, row[key]]));
    refuse(/adding its exact withdrawal record/, "index", withdrawn, list);
    index(withdrawn, [], [tombstone]);
    assert.deepEqual(read("index", withdrawn, list).changes, [{ action: "withdraw", entry: `${row.catalogId}@${row.version}` }]);
    refuse(/withdrawal record is immutable/, "index", list, withdrawn);
    const unindexed = tree("metadata-mismatch"), wrong = { ...row, artifactSha256: "0".repeat(64) };
    artifact(unindexed, wrong, example);
    index(unindexed, [wrong]);
    refuse(/exact-file digest/, "index", unindexed, seed);
    console.log("PASS: extracted starter is empty; sample review works; exact listing/withdrawal pass; changed bytes, duplicate-key JSON, governance drift, unexpected workflow files, and withdrawn-version reuse are refused.");
} finally { fs.rmSync(scratch, { recursive: true, force: true }); }
