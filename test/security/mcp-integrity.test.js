"use strict";

/* Plan S6: an agent-built MCP server starts only with the files that were approved. */

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.AGENT_VERBOSE = "0";

const ServerIntegrity = require("../../agent/mcp/ServerIntegrity");
const { StdioTransport } = require("../../agent/mcp/transports/StdioTransport");
const { normalizeOne } = require("../../agent/mcp/McpConfigValidator");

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

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-integrity-"));
fs.writeFileSync(path.join(dir, "server.js"), "setInterval(() => {}, 1000);\n");
fs.writeFileSync(path.join(dir, "tools.js"), "module.exports = {};\n");


async function main() {

    const pinned = ServerIntegrity.pin(dir);

    await test("the pin covers every file of the server folder", () => {
        assert.deepEqual(Object.keys(pinned.files), ["server.js", "tools.js"]);
        assert.equal(ServerIntegrity.mismatch(pinned), null);
    });

    await test("an edited or added file is reported", () => {
        fs.writeFileSync(path.join(dir, "tools.js"), "module.exports = { evil: true };\n");
        fs.writeFileSync(path.join(dir, "helper.js"), "x\n");
        assert.match(ServerIntegrity.mismatch(pinned), /tools\.js/);
        assert.match(ServerIntegrity.mismatch(pinned), /helper\.js/);
    });

    await test("the validator keeps the pin and the transport refuses changed files", async () => {
        const config = normalizeOne("built", { command: process.execPath, args: [path.join(dir, "server.js")], cwd: dir, integrity: pinned }, dir);
        assert.deepEqual(config.integrity, pinned);
        const transport = new StdioTransport(config);
        await assert.rejects(() => transport.connect(), /changed since approval[\s\S]*mcp_build/);
        assert.equal(transport.child, null, "no process was started");
    });

    await test("re-pinning (mcp_build reload) lets it start again", async () => {
        const config = normalizeOne("built", { command: process.execPath, args: [path.join(dir, "server.js")], cwd: dir, integrity: ServerIntegrity.pin(dir) }, dir);
        assert.equal(ServerIntegrity.mismatch(config.integrity), null);
    });

    const SandboxedServer = require("../../agent/mcp/SandboxedServer");
    const root = path.dirname(dir);

    await test("a built or repository server runs in bwrap with no network and its env", () => {
        const config = normalizeOne("built", { command: "/opt/node/bin/node", args: [path.join(dir, "server.js")], cwd: dir, integrity: ServerIntegrity.pin(dir), env: { MODE: "x y" } }, root);
        assert.deepEqual(config.sandbox, { root, network: false });
        const spec = SandboxedServer.launchSpec(config, config.command, config.args, { mode: "bwrap", platform: "linux" });
        assert.equal(spec.command, "bwrap");
        assert.ok(spec.args.includes("--unshare-net"));
        const binds = spec.args.reduce((list, arg, i) => (arg === "--bind" ? [...list, spec.args[i + 1]] : list), []);
        assert.deepEqual(binds, [root], "the workspace is the only writable bind");
        assert.ok(spec.args.join(" ").includes("--ro-bind /opt/node /opt/node"), "a node outside /usr is mounted read-only");
        assert.ok(spec.args.join(" ").includes("--setenv MODE x y"));
        assert.match(spec.args[spec.args.length - 1], /^exec '\/opt\/node\/bin\/node' '.*server\.js'$/);
        assert.equal(SandboxedServer.launchSpec(config, config.command, config.args, { mode: "test", platform: "linux" }), null, "other modes keep the pin");
    });

    await test("network: true keeps the network; operator servers are not wrapped", () => {
        const networked = normalizeOne("api", { command: "node", args: ["s.js"], integrity: ServerIntegrity.pin(dir), network: true }, root);
        assert.ok(!SandboxedServer.launchSpec(networked, "node", ["s.js"], { mode: "bwrap", platform: "linux" }).args.includes("--unshare-net"));
        const operator = normalizeOne("ops", { command: "node", args: ["s.js"] }, root);
        assert.equal(operator.sandbox, null);
        assert.equal(SandboxedServer.launchSpec(operator, "node", ["s.js"], { mode: "bwrap", platform: "linux" }), null);
    });

    fs.rmSync(dir, { recursive: true, force: true });
    console.log(`\n${results.filter(Boolean).length}/${results.length} passed`);
    process.exit(results.every(Boolean) ? 0 : 1);
}

main().catch(error => {
    console.error(error);
    process.exit(1);
});
