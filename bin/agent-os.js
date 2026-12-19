#!/usr/bin/env node
"use strict";

// Unmapped private CLI preview: the package name/bin map and system service
// controls are intentionally unchanged. Starts only the legacy foreground Core.
const fs = require("node:fs");
const path = require("node:path");
const { version } = require("../package.json");

const usage = "Usage: node bin/agent-os.js version | doctor --config ABSOLUTE_FILE --port PORT | start --config ABSOLUTE_FILE --port PORT";
const host = "127.0.0.1";

function configFile(value) {
    if (typeof value !== "string" || !path.isAbsolute(value) || value !== path.resolve(value)) {
        throw new Error("Use an absolute, normalized path to the local configuration file.");
    }
    try {
        const record = fs.lstatSync(value);
        if (!record.isFile() || fs.realpathSync(value) !== value ||
            (process.platform !== "win32" && (record.uid !== process.geteuid() || (record.mode & 0o077) !== 0 || record.nlink !== 1))) {
            throw new Error("Not an eligible local configuration file.");
        }
        fs.accessSync(value, fs.constants.R_OK);
        return value;
    } catch { throw new Error("Use a readable, private, operator-owned regular configuration file, not a link."); }
}

function invocation(argv) {
    const [command, configFlag, configPath, portFlag, rawPort, ...extra] = argv;
    if (command === "version" && argv.length === 1) return { command };
    if (!(["start", "doctor"].includes(command) && configFlag === "--config" && portFlag === "--port" && !extra.length &&
        typeof rawPort === "string" && /^[1-9][0-9]{0,4}(?![\s\S])/.test(rawPort) && Number(rawPort) <= 65535)) throw new Error(usage);
    const config = configFile(configPath);
    return { command, config, host, port: Number(rawPort), serveArgs: ["--serve", rawPort, "--host", host] };
}

function childEnvironment(config, ambient = process.env) {
    const inherited = Object.fromEntries(Object.entries(ambient).filter(([key, value]) => typeof value === "string" &&
        /^(?:PATH|HOME|USERPROFILE|APPDATA|LOCALAPPDATA|SYSTEMROOT|WINDIR|COMSPEC|PATHEXT|TEMP|TMP|TMPDIR)$/i.test(key)));
    return { ...inherited, AGENT_ENV_FILE: config };
}

if (require.main === module) {
    try {
        const selected = invocation(process.argv.slice(2));
        if (selected.command === "version") console.log(version);
        else if (selected.command === "doctor") {
            // No config contents, provider calls, process launch or health claim.
            console.log(JSON.stringify({ schemaVersion: 1, version,
                configFile: process.platform === "win32" ? "readable-file-acl-unverified" : "readable-private-file",
                bind: { host, port: selected.port }, readiness: "not-checked", serviceManagement: "not-supported-in-preview" }));
        } else {
            // Prepare exactly one foreground Core in this process. An extra
            // wrapper process would not reliably stop its child on Windows.
            const clean = childEnvironment(selected.config);
            for (const key of Object.keys(process.env)) delete process.env[key];
            Object.assign(process.env, clean);
            process.argv.splice(2, process.argv.length - 2, ...selected.serveArgs);
            // Same startup order as the unchanged legacy executable.
            try { require("../agent/update/UpdateSwap").bootGuard(path.resolve(__dirname, "..")); }
            catch (error) { process.stderr.write(`agent: the update check was skipped (${error.message})\n`); }
            const env = require("../agent/config/EnvFile");
            env.load();
            env.warnIgnoredOnce();
            const cli = require("./agent.js");
            cli.main().catch(error => {
                process.stderr.write(`agent: ${error.stack || error.message}\n`);
                process.exitCode = cli.EXIT.FAILED;
            });
        }
    } catch (error) { console.error(error.message); process.exitCode = 2; }
}
module.exports = { invocation, childEnvironment };
