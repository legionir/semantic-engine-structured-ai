"use strict";

const crypto = require("crypto");
const path = require("path");
const Settings = require("../config");

/* Web console command — EXECUTION_PLAN Phase 26. */


function isLoopback(host) {
    const value = String(host || "").replace(/^\[|\]$/g, "").toLowerCase();
    return value === "localhost" || value === "::1" || /^127\.\d+\.\d+\.\d+$/.test(value);
}


/*
| Plan S8: a console reachable from the network with a short, guessable
| token is refused (unless the operator insists with --allow-weak-token);
| on loopback the doctor only warns. No token at all is fine: a random
| one is generated at each start.
*/
function weakTokenRefusal(token, host, allowWeak) {

    const value = String(token || "");

    if (!value || value.length >= 24 || allowWeak || isLoopback(host)) {
        return null;
    }

    return `AGENT_CONSOLE_TOKEN is only ${value.length} characters and --host ${host} is reachable from the network. ` +
        "Use at least 24 random characters (node -e \"console.log(require('crypto').randomBytes(32).toString('base64url'))\"), " +
        "bind to 127.0.0.1, or pass --allow-weak-token.";
}

class ServeCommand {
    constructor({ repoRoot } = {}) {
        this.repoRoot = repoRoot || path.resolve(__dirname, "../..");
    }

    async execute(runtime, options = {}) {
        if (options.interactive) {
            const error = new Error("--serve cannot be combined with --interactive");
            error.exitCode = 2;
            throw error;
        }

        /* the served console keeps a persistent application log and
           records crashes; plain CLI runs and tests do not write it */
        const { logs } = require("../runtime/LogStore");
        const { resolveDataHome } = require("../projects/ProjectStore");
        try {
            logs.persistTo(path.join(resolveDataHome(), "logs"));
        } catch (error) {
            process.stderr.write(`agent: application log file disabled (${error.message})\n`);
        }
        logs.installProcessHooks();

        const host = options.host || "127.0.0.1";
        const weak = weakTokenRefusal(Settings.get("AGENT_CONSOLE_TOKEN"), host, options.allowWeakToken === true);

        if (weak) {
            const error = new Error(weak);
            error.exitCode = 2;
            throw error;
        }

        const { createServer } = require(path.join(this.repoRoot, "web", "server.js"));
        const console_ = createServer(runtime, {
            ...options,
            token: Settings.get("AGENT_CONSOLE_TOKEN") || crypto.randomBytes(24).toString("base64url")
        });
        const port = options.port || 7777;
        const address = await console_.listen(port, host);
        const passwordRequired = runtime.settings.get("AGENT_CONSOLE_PASSWORD_REQUIRED") === true;
        const consoleUrl = `http://${host === "0.0.0.0" ? "localhost" : host}:${address.port}${passwordRequired ? "" : `?token=${encodeURIComponent(console_.token)}`}`;

        process.stdout.write(
            `structured-ai console\n` +
            `  url       : ${consoleUrl}\n` +
            (passwordRequired ? "  auth      : password required\n" : `  token     : ${console_.token}\n`) +
            `  workspace : ${runtime.createRuntimeContext().runtime.workspace_root}\n` +
            `  approval  : ${runtime.getApprovalMode()}\n` +
            (logs.file() ? `  log file  : ${logs.file()}\n` : "")
        );
        logs.info("server", `Console listening on ${host}:${address.port}`);

        /* systemctl stop / restart: close the tools and processes first (3 s at most) */
        process.once("SIGTERM", () => {
            Promise.race([console_.close(), new Promise(resolve => setTimeout(resolve, 3000))]).finally(() => process.exit(0));
        });

        /* self-update: the new version confirms itself, and can restart (agent/update) */
        console_.updater?.attach({
            argv: process.argv.slice(1),
            cwd: process.cwd(),
            token: console_.token,
            close: () => console_.close(),
            exit: code => process.exit(code)
        });

        return console_;
    }
}


module.exports = {
    ServeCommand,
    weakTokenRefusal
};
