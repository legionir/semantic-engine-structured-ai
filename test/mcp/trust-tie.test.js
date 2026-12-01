"use strict";

/*
|--------------------------------------------------------------------------
| One trust mechanism for project MCP configuration (plan D8)
|--------------------------------------------------------------------------
|
| A stdio server from a folder's .mcp.json starts, and may be declared
| trusted, once the operator trusted that folder (WorkspaceTrust), or
| everywhere with MCP_TRUST_PROJECT_CONFIG. An untrusted folder gets
| neither.
|--------------------------------------------------------------------------
*/

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), "trust-tie-"));
process.env.STRUCTURED_AI_DATA_HOME = path.join(HOME, "home");
delete process.env.MCP_TRUST_PROJECT_CONFIG;

const REPO = path.resolve(__dirname, "..", "..");
const settings = require(path.join(REPO, "agent", "config"));
const validator = require(path.join(REPO, "agent", "mcp", "McpConfigValidator.js"));
const policy = require(path.join(REPO, "agent", "mcp", "McpTrustPolicy.js"));
const WorkspaceTrust = require(path.join(REPO, "agent", "projects", "WorkspaceTrust.js"));

const results = [];

function check(name, fn) {
    try {
        fn();
        results.push(true);
        console.log(`  ok   ${name}`);
    } catch (error) {
        results.push(false);
        console.log(`  FAIL ${name}\n       ${error.stack}`);
    }
}

const folder = fs.mkdtempSync(path.join(HOME, "repo-"));
const server = () => validator.normalize("local", { command: "node", args: ["server.js"], trusted: true }, { source: validator.SOURCES.PROJECT, workspaceRoot: folder });

check("an untrusted folder's stdio server neither starts nor is trusted", () => {
    const config = server();
    assert.equal(policy.isUntrustedStdio(config), true);
    assert.notEqual(config.trust, "trusted");
});

check("after the operator trusts the folder, it starts and may be trusted", () => {
    WorkspaceTrust.trust(folder);
    const config = server();
    assert.equal(policy.isUntrustedStdio(config), false);
    assert.equal(config.trust, "trusted");
});

check("MCP_TRUST_PROJECT_CONFIG extends it to every folder", () => {
    const other = fs.mkdtempSync(path.join(HOME, "other-"));
    const config = validator.normalize("x", { command: "node" }, { source: validator.SOURCES.WORKSPACE, workspaceRoot: other });
    assert.equal(policy.isUntrustedStdio(config), true);
    settings.set("MCP_TRUST_PROJECT_CONFIG", true);
    try {
        assert.equal(policy.isUntrustedStdio(config), false);
    } finally {
        settings.reset ? settings.reset("MCP_TRUST_PROJECT_CONFIG") : settings.set("MCP_TRUST_PROJECT_CONFIG", false);
    }
});

fs.rmSync(HOME, { recursive: true, force: true });
const passed = results.filter(Boolean).length;
console.log(`\n${passed}/${results.length} passed`);
process.exit(passed === results.length ? 0 : 1);
