"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { invocation, childEnvironment } = require("../../bin/agent-os");
const pkg = require("../../package.json");

test("the proposed foreground CLI passes only the existing local serve arguments", t => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "agent-os-cli-shape-")));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const file = path.join(root, "fixture.env");
    fs.writeFileSync(file, "SYNTHETIC_UNREAD_MARKER=not-a-setting\n", { mode: 0o600 });
    const args = ["start", "--config", file, "--port", "32123"];
    assert.deepEqual(invocation(args), { command: "start", config: file, host: "127.0.0.1", port: 32123,
        serveArgs: ["--serve", "32123", "--host", "127.0.0.1"] });
    const entry = path.join(__dirname, "../../bin/agent-os.js");
    const result = execFileSync(process.execPath, [entry, "doctor", ...args.slice(1)], { encoding: "utf8" });
    assert.equal(JSON.parse(result).readiness, "not-checked");
    assert.doesNotMatch(result, /SYNTHETIC_UNREAD_MARKER|fixture\.env/);
    assert.equal(execFileSync(process.execPath, [entry, "version"], { encoding: "utf8" }).trim(), pkg.version);
    for (const bad of [[...args, "--host", "0.0.0.0"], ["stop"], ["status"], ["start", "--config", "relative.env", "--port", "4"],
        ["start", "--config", root, "--port", "4"], [...args.slice(0, -1), "65536"], [...args.slice(0, -1), "32123\n"]]) {
        assert.throws(() => invocation(bad));
    }
    if (process.platform !== "win32") {
        const alias = path.join(root, "link.env");
        fs.symlinkSync(file, alias);
        assert.throws(() => invocation(["start", "--config", alias, "--port", "1"]), /regular configuration file/);
        fs.chmodSync(file, 0o644);
        assert.throws(() => invocation(args), /private/);
    }
});

test("the proposed CLI does not repoint the existing global bin or preserve ambient service overrides", () => {
    assert.deepEqual(pkg.bin, { agent: "bin/agent.js" });
    const selected = path.resolve("synthetic-fixture.env");
    assert.deepEqual(childEnvironment(selected, { PATH: "fixture bin", Path: "fixture Windows bin", SystemRoot: "fixture windows",
        AGENT_ENV_FILE: "ambient.env", AGENT_CONSOLE_TOKEN: "synthetic", NODE_OPTIONS: "synthetic load hook", AGENT_BASE_URL: "synthetic network" }),
        { PATH: "fixture bin", Path: "fixture Windows bin", SystemRoot: "fixture windows", AGENT_ENV_FILE: selected });
});
