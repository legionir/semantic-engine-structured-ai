"use strict";

/*
| .env loading (agent/config/EnvFile.js) and .env.example (ci/env-example.js):
|   - the dotenv format: export, comments, quotes, escapes, multi-line values;
|   - the file fills in only what the environment did not set;
|   - AGENT_ENV_FILE names another file (it must exist), or none;
|   - bin/agent.js loads it before any setting is read;
|   - .env.example is current and lists every setting and process variable once.
*/

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const REPO = path.resolve(__dirname, "..", "..");
const EnvFile = require(path.join(REPO, "agent", "config", "EnvFile"));
const EnvExample = require(path.join(REPO, "ci", "env-example"));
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


async function main() {

    const temp = fs.mkdtempSync(path.join(os.tmpdir(), "env-file-"));

    await test("the dotenv format: export, comments, quotes, escapes and multi-line values", () => {
        const parsed = EnvFile.parse([
            "\uFEFF# a comment",
            "",
            "AGENT_MODEL=qwen2.5-coder:32b",
            "export AGENT_PROVIDER=ollama",
            "  SPACED = value with spaces   # trailing comment",
            "HASH=a#b",
            "SINGLE='literal $HOME \\n # kept'",
            "DOUBLE=\"line\\nnext \\\"quoted\\\" \\\\ end\" # comment",
            "MULTI=\"first",
            "second\"",
            "EMPTY=",
            "not a line",
            "1BAD=x",
            "CRLF=yes\r"
        ].join("\n"));

        assert.deepEqual(parsed, {
            AGENT_MODEL: "qwen2.5-coder:32b",
            AGENT_PROVIDER: "ollama",
            SPACED: "value with spaces",
            HASH: "a#b",
            SINGLE: "literal $HOME \\n # kept",
            DOUBLE: "line\nnext \"quoted\" \\ end",
            MULTI: "first\nsecond",
            EMPTY: "",
            CRLF: "yes"
        });
    });

    await test("the file fills in only what the environment did not set", () => {
        const file = path.join(temp, "one.env");
        fs.writeFileSync(file, "AGENT_MODEL=from-file\nAGENT_API_KEY=file-key\nEMPTY_IN_ENV=file\n");
        const env = { AGENT_MODEL: "from-shell", EMPTY_IN_ENV: "" };

        const result = EnvFile.load({ env, file });

        assert.equal(env.AGENT_MODEL, "from-shell", "the real environment wins");
        assert.equal(env.AGENT_API_KEY, "file-key");
        assert.equal(env.EMPTY_IN_ENV, "", "set to empty is still set");
        assert.deepEqual(result.keys, ["AGENT_API_KEY"]);
        assert.deepEqual(result.skipped.sort(), ["AGENT_MODEL", "EMPTY_IN_ENV"]);
        assert.equal(EnvFile.loaded().file, file);
    });

    await test("AGENT_ENV_FILE names another file, which must exist; none loads nothing", () => {
        const file = path.join(temp, "named.env");
        fs.writeFileSync(file, "PORT=8123\n");

        const env = { AGENT_ENV_FILE: file };
        EnvFile.load({ env });
        assert.equal(env.PORT, "8123");

        assert.throws(() => EnvFile.load({ env: { AGENT_ENV_FILE: path.join(temp, "missing.env") } }), /does not exist/);

        const none = { AGENT_ENV_FILE: "none" };
        assert.equal(EnvFile.load({ env: none }), null);
        assert.deepEqual(Object.keys(none), ["AGENT_ENV_FILE"]);
        assert.equal(EnvFile.loaded(), null);

        assert.deepEqual(EnvFile.defaultFile({}), { file: path.join(REPO, ".env"), required: false }, "the install folder's .env, never a workspace's");
    });

    await test("bin/agent.js loads the file before a setting is read, and doctor names it", () => {
        const file = path.join(temp, "cli.env");
        fs.writeFileSync(file, "ENDPOINT_MAIN_MODEL=model-from-dotenv\n");
        const env = { ...process.env, AGENT_ENV_FILE: file, STRUCTURED_AI_DATA_HOME: path.join(temp, "data") };
        delete env.ENDPOINT_MAIN_MODEL;

        const run = spawnSync(process.execPath, ["-e", [
            "process.argv = [process.argv[0], 'bin/agent.js'];",
            "require('./agent/config/EnvFile').load();",
            "console.log(JSON.stringify({ model: require('./agent/config').get('ENDPOINT_MAIN_MODEL'), loaded: require('./agent/config/EnvFile').loaded() }));"
        ].join("\n")], { cwd: REPO, env, encoding: "utf8" });
        assert.equal(run.status, 0, run.stderr);
        const out = JSON.parse(run.stdout.trim().split("\n").pop());
        assert.equal(out.model, "model-from-dotenv");
        assert.deepEqual(out.loaded.keys, ["ENDPOINT_MAIN_MODEL"]);

        const missing = spawnSync(process.execPath, ["bin/agent.js", "--help"], { cwd: REPO, env: { ...env, AGENT_ENV_FILE: path.join(temp, "nope.env") }, encoding: "utf8" });
        assert.equal(missing.status, 2);
        assert.match(missing.stderr, /AGENT_ENV_FILE names .*nope\.env, which does not exist/);

        const source = fs.readFileSync(path.join(REPO, "bin", "agent.js"), "utf8");
        assert.ok(source.indexOf("EnvFile\").load()") < source.indexOf("require(\"../agent/cli\")"), "loaded before the CLI (and settings) are required");
    });

    await test("AGENT_MODEL in .env is ignored with one warning, and doctor says so", () => {
        const file = path.join(temp, "retired.env");
        fs.writeFileSync(file, "AGENT_MODEL=old-global-model\nPORT=8124\n");
        const env = {};
        const result = EnvFile.load({ env, file });
        assert.deepEqual(result.ignored, ["AGENT_MODEL"]);

        EnvFile.resetWarnings();
        const written = [];
        const lines = EnvFile.warnIgnoredOnce({ env: {}, write: text => written.push(text) });
        assert.equal(lines.length, 1);
        assert.match(written[0], /AGENT_MODEL in .*retired\.env .*ignored.*ENDPOINT_MAIN_MODEL.*--model/);
        assert.deepEqual(EnvFile.warnIgnoredOnce({ env: {}, write: text => written.push(text) }), [], "one warning per process");
        assert.equal(written.length, 1);

        const { ignoredSettingsCheck } = require(path.join(REPO, "agent", "cli", "ServerDoctor"));
        const line = ignoredSettingsCheck();
        assert.equal(line.status, "warn");
        assert.match(line.detail, /AGENT_MODEL is set in .*retired\.env but no longer read/);

        /* and the CLI prints it once on stderr */
        const run = spawnSync(process.execPath, ["bin/agent.js", "--help"], {
            cwd: REPO,
            env: { ...process.env, AGENT_ENV_FILE: file, STRUCTURED_AI_DATA_HOME: path.join(temp, "data2") },
            encoding: "utf8"
        });
        assert.equal((run.stderr.match(/AGENT_MODEL/g) || []).length, 1, run.stderr);
        EnvFile.load({ env: {}, file: path.join(temp, "cli.env") });
    });

    await test(".env.example is current and lists every setting and process variable exactly once", () => {
        const text = fs.readFileSync(EnvExample.TARGET, "utf8");
        console.log("ENV_EXAMPLE_START\\n" + EnvExample.render() + "\\nENV_EXAMPLE_END");
        assert.equal(text.replace(/\r\n/g, "\n"), EnvExample.render(), "run node ci/env-example.js");

        const { DEFINITIONS } = require(path.join(REPO, "agent", "config", "SettingsSchema"));
        const listed = EnvExample.listed(text);
        const expected = [...EnvExample.PROCESS_VARIABLES.map(item => item.key), ...DEFINITIONS.map(item => item.key)];
        assert.deepEqual([...listed].sort(), [...expected].sort());
        assert.equal(new Set(listed).size, listed.length, "no variable twice");

        /* every line is commented out, and no secret has a value */
        assert.ok(!/^[A-Z]/m.test(text));
        for (const definition of DEFINITIONS.filter(item => item.secret)) assert.match(text, new RegExp(`^# ${definition.key}=$`, "m"));
        assert.match(text, /^# CONSOLE_BASE_PATH=$/m);
        assert.match(text, /^# PORT=$/m);
    });

    fs.rmSync(temp, { recursive: true, force: true });

    const failed = results.filter(ok => !ok).length;
    console.log(`\n${results.length - failed}/${results.length} passed`);
    process.exitCode = failed ? 1 : 0;
}


main().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
