"use strict";

/*
|--------------------------------------------------------------------------
| SandboxedServer — stdio MCP servers from the workspace run in bwrap
|--------------------------------------------------------------------------
|
| A server the agent built (.agent/mcp-servers) or one a repository file
| declared (.mcp.json, .agent/mcp.json) is code from the workspace, so
| with PROCESS_SANDBOX_MODE=bwrap it gets the same jail as a terminal
| command (plan S6): the workspace is the only writable folder, .git and
| .agent are read-only, and there is no network unless the definition
| says `"network": true`. Servers the operator configured (registry,
| MCP_SERVERS, the console catalogue) start as before. Other modes keep
| the hash pin (ServerIntegrity) as the guard.
|--------------------------------------------------------------------------
*/

const path = require("path");
const { bwrapLaunchSpec } = require("../tools/process/SandboxProvider");
const Settings = require("../config");


const quote = value => `'${String(value).replace(/'/g, "'\\''")}'`;


/* the folder holding the node binary when it is not already under /usr */
function runtimeBinds(command) {

    const dir = path.dirname(path.dirname(command));

    return path.isAbsolute(command) && !/^\/(usr|bin|lib)(\/|$)/.test(dir) ? ["--ro-bind", dir, dir] : [];
}


/* → { command, args, options } or null when the server starts unwrapped */
function launchSpec(config, command, args, { mode, platform = process.platform } = {}) {

    if (!config || !config.sandbox || mode !== "bwrap" || platform !== "linux") {
        return null;
    }

    const spec = bwrapLaunchSpec({
        ctx: { root: config.sandbox.root },
        command: `exec ${[command, ...args].map(quote).join(" ")}`,
        cwd: config.cwd || config.sandbox.root,
        platform,
        detached: false
    });

    let wrapped = spec.args;

    if (config.sandbox.network) wrapped = wrapped.filter(arg => arg !== "--unshare-net");

    const separator = wrapped.indexOf("--");
    const env = Object.entries(config.env || {}).flatMap(([key, value]) => ["--setenv", key, String(value)]);

    wrapped = [...wrapped.slice(0, separator), ...runtimeBinds(command), ...env, ...wrapped.slice(separator)];

    return { command: spec.command, args: wrapped, options: { ...spec.options, stdio: ["pipe", "pipe", "pipe"] } };
}


function sandboxMode() {

    try {
        return Settings.get("PROCESS_SANDBOX_MODE");
    } catch {
        return null;
    }
}


module.exports = { launchSpec, sandboxMode };
