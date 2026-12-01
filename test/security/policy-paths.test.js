"use strict";

/*
| Plan S4: a path argument is judged on every spelling of the place it
| names, including the real location behind a symlink. Each case below
| passed the rules before (two of them were reproduced end to end).
*/

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const workspace = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "policy-paths-")));
process.env.WORKSPACE_ROOT = workspace;
process.env.AGENT_VERBOSE = "0";

const { PolicyEngine } = require("../../agent/policy/PolicyEngine");
const PathForms = require("../../agent/policy/PathForms");
const POLICY = require("../../agent/registry/policy.json");
const TOOL_GROUPS = require("../../agent/registry/tool_groups.json");

const results = [];

async function test(name, fn) {
    try {
        await fn();
        results.push(true);
        console.log(`  ok   ${name}`);
    } catch (error) {
        results.push(false);
        console.log(`  FAIL ${name}\n       ${error && error.stack || error}`);
    }
}

function link(target, name) {
    try {
        fs.symlinkSync(target, path.join(workspace, name), "dir");
        return true;
    } catch {
        return false;
    }
}


async function main() {

    fs.mkdirSync(path.join(workspace, ".git"), { recursive: true });
    fs.writeFileSync(path.join(workspace, ".git", "config"), "[core]\n");
    fs.mkdirSync(path.join(workspace, "agent", "registry"), { recursive: true });
    fs.writeFileSync(path.join(workspace, "agent", "registry", "policy.json"), "{}");
    fs.mkdirSync(path.join(workspace, "src"), { recursive: true });

    const linked = link(".git", "g") && link(path.join("agent", "registry"), "reg") && link(path.join(".git", "hooks-new"), "dangling");

    const engine = new PolicyEngine({ policy: POLICY, toolGroups: TOOL_GROUPS });
    const decide = (tool, args) => engine.evaluate(tool, args, "main_agent", { root: workspace }).decision;

    await test("dot segments and doubled slashes reach the deny rules", () => {
        const cases = [
            ["fs_write", { path: "agent/registry/./policy.json", content: "{}" }],
            ["fs_write", { path: "agent/x/../registry/policy.json", content: "{}" }],
            ["fs_edit", { path: "agent//registry//policy.json", old_text: "a", new_text: "b" }],
            ["fs_write", { path: "./.git/config", content: "x" }],
            ["fs_write", { path: ".git//config", content: "x" }],
            ["fs_write", { path: "src/../.git/config", content: "x" }],
            ["fs_move", { source: "a.txt", destination: "src/./../.git/hooks/pre-commit" }]
        ];
        for (const [tool, args] of cases) {
            assert.equal(decide(tool, args), "deny", `${tool} ${JSON.stringify(args)}`);
        }
    });

    await test("a symlink into .git or onto the policy is judged by where it leads", () => {
        if (!linked) {
            console.log("       (symlinks unavailable here; skipped)");
            return;
        }
        const cases = [
            ["fs_write", { path: "g/config", content: "[core]\n\tfsmonitor = x\n" }],
            ["fs_edit", { path: "g/config", old_text: "a", new_text: "b" }],
            ["fs_write", { path: "g/hooks/pre-commit", content: "x" }],
            ["fs_write", { path: "reg/policy.json", content: "{}" }],
            ["fs_write", { path: "dangling/pre-commit", content: "x" }],
            ["fs_move", { source: "x.txt", destination: "g/hooks/post-commit" }],
            ["apply_patch", { patch: "", paths: ["g/config"] }]
        ];
        for (const [tool, args] of cases) {
            assert.equal(decide(tool, args), "deny", `${tool} ${JSON.stringify(args)}`);
        }
    });

    await test("plan S5: the agent's control directory is refused, its editable parts are not", () => {
        for (const target of [".agent/project.json", ".agent/mcp.json", ".agent/sessions/s.json", "sub/.agent/journal/x", ".agent/./project.json"]) {
            assert.equal(decide("fs_write", { path: target, content: "{}" }), "deny", target);
        }
        assert.equal(decide("fs_move", { source: "a.json", destination: ".agent/mcp.json" }), "deny");
        assert.equal(decide("apply_patch", { patch: "", paths: [".agent/project.json"] }), "deny");
        for (const target of [".agent/rules/style.md", ".agent/skills/x/SKILL.md", ".agent/mcp-servers/demo/tools.js"]) {
            assert.notEqual(decide("fs_write", { path: target, content: "x" }), "deny", target);
        }
    });

    await test("ordinary paths keep their previous decision", () => {
        assert.notEqual(decide("fs_write", { path: "src/app.js", content: "x" }), "deny");
        assert.notEqual(decide("fs_write", { path: "src\\app.js", content: "x" }), "deny");
        assert.notEqual(decide("fs_write", { path: "docs/git-notes.md", content: "x" }), "deny");
        assert.equal(decide("fs_read", { path: "g/config" }), decide("fs_read", { path: ".git/config" }));
    });

    await test("PathForms lists raw, normalized and real spellings", () => {
        const list = PathForms.forms("agent/x/../registry/./policy.json", workspace);
        assert.ok(list.includes("agent/x/../registry/./policy.json"));
        assert.ok(list.includes("agent/registry/policy.json"));
        if (linked) {
            assert.equal(PathForms.strictest(PathForms.forms("g/config", workspace)), ".git/config");
            assert.equal(PathForms.strictest(PathForms.forms("dangling/x", workspace)), ".git/hooks-new/x");
        }
    });

    await test("plan S7: the approval learns where a path really lands", () => {
        const resolved = PathForms.resolvedPaths({ path: "agent/x/../registry/policy.json", content: "a/../b", paths: ["src/app.js"] }, workspace);
        assert.equal(resolved["agent/x/../registry/policy.json"], "agent/registry/policy.json");
        assert.equal(resolved["src/app.js"], undefined, "a path that lands where it says is not repeated");
        assert.equal(resolved["a/../b"], undefined, "content is not a path");
        if (linked) assert.equal(PathForms.resolvedPaths({ path: "g/config" }, workspace)["g/config"], ".git/config");
    });

    fs.rmSync(workspace, { recursive: true, force: true });
    console.log(`\n${results.filter(Boolean).length}/${results.length} passed`);
    process.exit(results.every(Boolean) ? 0 : 1);
}

main().catch(error => {
    console.error(error);
    process.exit(1);
});
