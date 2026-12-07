"use strict";

/*
|--------------------------------------------------------------------------
| git_init (R28)
|--------------------------------------------------------------------------
|
| A workspace folder that is not a repository yet is a normal state; the
| agent must be able to create the repository itself. The tool is declared
| in tools.json, implemented, and needs approval like other git mutations.
|--------------------------------------------------------------------------
*/

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const DATA_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "git-init-"));
process.env.WORKSPACE_ROOT = DATA_HOME;

const REPO = path.resolve(__dirname, "..", "..");

const { ToolContext } = require(path.join(REPO, "agent", "tools", "ToolContext.js"));
const GitTools = require(path.join(REPO, "agent", "tools", "git", "GitTools.js"));

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

const ctxOf = folder => new ToolContext({
    agent: "test",
    project: { projectId: "p1", workspaceRoot: folder }
});


test("git_init creates a repository and reports the branch", async () => {

    const folder = path.join(DATA_HOME, "fresh");
    fs.mkdirSync(folder);

    const result = await GitTools.git_init({ cwd: "fresh" }, ctxOf(DATA_HOME));

    assert.ok(fs.existsSync(path.join(folder, ".git", "HEAD")), ".git/HEAD created");
    assert.match(result.stdout, /##/, "status shows the branch line");
});


test("git_init honours initial_branch", async () => {

    const folder = path.join(DATA_HOME, "named");
    fs.mkdirSync(folder);

    await GitTools.git_init({ cwd: "named", initial_branch: "trunk" }, ctxOf(DATA_HOME));

    const head = fs.readFileSync(path.join(folder, ".git", "HEAD"), "utf8");
    assert.match(head, /ref: refs\/heads\/trunk/);
});


test("git_init is declared, implemented and gated like other git mutations", () => {

    const declared = require(path.join(REPO, "agent", "registry", "tools.json"))
        .some(tool => tool.function.name === "git_init");
    assert.equal(declared, true, "declared in tools.json");

    const grouped = require(path.join(REPO, "agent", "registry", "tool_groups.json"))
        .git.tools.includes("git_init");
    assert.equal(grouped, true, "member of the git group");

    const rule = require(path.join(REPO, "agent", "registry", "policy.json"))
        .rules.find(rule => Array.isArray(rule.tools) && rule.tools.includes("git_init"));
    assert.equal(rule && rule.action, "require_approval", "needs approval");
});


(async () => {

    let failed = 0;

    for (const { name, fn } of tests) {

        try {
            await fn();
            console.log(`  ok   ${name}`);
        } catch (error) {
            failed++;
            console.log(`  FAIL ${name}\n       ${error.stack}`);
        }
    }

    fs.rmSync(DATA_HOME, { recursive: true, force: true });
    console.log(`\n${tests.length - failed}/${tests.length} passed`);
    process.exit(failed ? 1 : 0);

})();
