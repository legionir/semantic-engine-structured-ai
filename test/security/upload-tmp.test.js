"use strict";

/*
| Plan S5 task 4 / D3: attachments stay in <project>/upload_tmp, which
| ignores itself for git (`*`) and drops files older than a day on the next
| upload. A user's own .gitignore there is left alone.
*/

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { prepareUploadDirectory } = require("../../web/server/routes/tasks");

const results = [];

function test(name, fn) {
    try {
        fn();
        results.push(true);
        console.log(`  ok   ${name}`);
    } catch (error) {
        results.push(false);
        console.log(`  FAIL ${name}\n       ${error && error.stack || error}`);
    }
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), "upload-tmp-"));
const day = 24 * 60 * 60 * 1000;

test("upload_tmp ignores itself for git", () => {
    const directory = path.join(root, "a", "upload_tmp");
    fs.mkdirSync(directory, { recursive: true });
    prepareUploadDirectory(path.dirname(directory));
    assert.equal(fs.readFileSync(path.join(directory, ".gitignore"), "utf8"), "*\n");
});

test("an existing .gitignore is not rewritten", () => {
    const directory = path.join(root, "b", "upload_tmp");
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(directory, ".gitignore"), "custom\n");
    prepareUploadDirectory(path.dirname(directory));
    assert.equal(fs.readFileSync(path.join(directory, ".gitignore"), "utf8"), "custom\n");
});

test("day-old attachments are swept, fresh ones and folders kept", () => {
    const directory = path.join(root, "c", "upload_tmp");
    fs.mkdirSync(path.join(directory, "folder"), { recursive: true });
    const now = Date.now();
    fs.writeFileSync(path.join(directory, "old.png"), "x");
    fs.writeFileSync(path.join(directory, "new.png"), "x");
    const old = new Date(now - day - 60000);
    fs.utimesSync(path.join(directory, "old.png"), old, old);
    prepareUploadDirectory(path.dirname(directory), now);
    assert.equal(fs.existsSync(path.join(directory, "old.png")), false);
    assert.equal(fs.existsSync(path.join(directory, "new.png")), true);
    assert.equal(fs.existsSync(path.join(directory, "folder")), true);
    assert.equal(fs.existsSync(path.join(directory, ".gitignore")), true);
});

test("the upload route checks the symlink before it writes or sweeps", () => {
    const source = fs.readFileSync(path.join(__dirname, "..", "..", "web", "server", "routes", "tasks.js"), "utf8");
    const check = source.indexOf('fs.mkdirSync(projectPath(realRoot, "upload_tmp")');
    const prepare = source.indexOf("prepareUploadDirectory(realRoot)");
    assert.ok(check > 0 && prepare > check, "prepareUploadDirectory runs only after the containment check");
});

fs.rmSync(root, { recursive: true, force: true });

const failed = results.filter(ok => !ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
