"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { test } = require("node:test");
const { projectRootHash } = require("../../agent/projects/ProjectRegistry");
const { inspect } = require("./fixtures/managed-generation-readback");
const fixtureReader = path.join(__dirname, "fixtures/managed-generation-readback.js");
const member = (root, name) => path.join(root, "managed", name, "agent", "project.json");
const workspace = (root, name) => path.join(root, "managed", name, "files");

function populate(root) {
    function write(file, data) {
        fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
        fs.writeFileSync(file, JSON.stringify(data) + "\n", { mode: 0o600, flag: "wx" });
    }
    write(path.join(root, "core", "settings-overrides.json"), { MAX_ITERATIONS: 21 });
    for (const [name, value] of [["alpha", 31], ["beta", 32]]) {
        fs.mkdirSync(workspace(root, name), { recursive: true, mode: 0o700 });
        write(member(root, name), { version: "1", settings: { MAX_ITERATIONS: value } });
    }
}

test("cold managed readback binds both subtrees to one staged generation and its planned final path", { skip: process.platform !== "linux" }, t => {
    const top = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "managed-generation-")));
    t.after(() => fs.rmSync(top, { recursive: true, force: true }));
    const stage = path.join(top, "stage"), finalDirectory = path.join(top, "installation"), alternate = path.join(top, "same-content");
    populate(stage);
    populate(alternate);
    const held = JSON.stringify({ finalDirectory, snapshot: inspect(stage) });
    const ids = ["alpha", "beta"].map(name => [name, projectRootHash(workspace(finalDirectory, name))]);
    for (const [name, id] of ids) assert.notEqual(id, projectRootHash(workspace(stage, name)));
    function observe(root, accepted) {
        const child = spawnSync(process.execPath, [fixtureReader, root, held], { cwd: top, env: {}, timeout: 5000, encoding: "utf8" });
        assert.ifError(child.error);
        assert.equal(child.signal, null);
        assert.equal(child.status, accepted ? 0 : 1);
        assert.equal(child.stdout, accepted ? "fixture-generation-matches\n" : "");
        assert.equal(child.stderr, accepted ? "" : "fixture-generation-refused\n");
    }
    observe(finalDirectory, false);
    observe(stage, false);
    // Identical bytes written into a different tree do not make it the
    // retained generation, even once it occupies the exact destination.
    for (const name of ["alpha", "beta"]) assert.deepEqual(fs.readFileSync(member(stage, name)), fs.readFileSync(member(alternate, name)));
    fs.renameSync(alternate, finalDirectory);
    observe(finalDirectory, false);
    fs.renameSync(finalDirectory, alternate);

    // This is only an owned fixture rename into an empty destination. It
    // is not the native no-replace publisher or a verified durable commit.
    fs.renameSync(stage, finalDirectory);
    assert.equal(fs.existsSync(stage), false);
    observe(finalDirectory, true);
    for (const [name, id] of ids) assert.equal(projectRootHash(fs.realpathSync(workspace(finalDirectory, name))), id);
    fs.writeFileSync(member(finalDirectory, "beta"), '{"version":"1","settings":{"MAX_ITERATIONS":37}}\n');
    observe(finalDirectory, false);
});
