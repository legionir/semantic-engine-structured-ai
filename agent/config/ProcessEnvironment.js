"use strict";

/*
|--------------------------------------------------------------------------
| Process environment (plan D8)
|--------------------------------------------------------------------------
|
| The settings layer is the one place the environment is read. Runtime
| settings go through the settings store (settings.get). The few variables
| that are not settings are declared here, so a new direct read is a
| visible decision instead of a stray process.env.X in some module:
|
|   invocation  how the command line was called (the task, where the log
|               goes, whether the final answer is printed)
|   platform    signals the host sets (container detection)
|   reference   a variable a configuration file names itself (${VAR} in
|               an MCP server definition)
|
| SHELL, COMSPEC and NO_COLOR stay direct reads: they describe the user's
| terminal, and the structural test allows exactly those.
|--------------------------------------------------------------------------
*/

const INVOCATION = new Set(["AGENT_TASK", "AGENT_LOG_STREAM", "AGENT_PRINT_FINAL"]);
/* INVOCATION_ID: started by systemd; pm_id: by pm2 (both restart a process that exits) */
const PLATFORM = new Set(["KUBERNETES_SERVICE_HOST", "INVOCATION_ID", "pm_id", "NODE_ENV", "SystemRoot"]);


function declared(name) {

    if (!INVOCATION.has(name) && !PLATFORM.has(name)) {
        throw new Error(`${name} is not a declared process variable; read a setting instead`);
    }
}


/* a declared invocation or platform variable, or undefined */
function read(name) {

    declared(name);
    return process.env[name];
}


/* the CLI hands its task to the runtime (and the tools it starts) */
function write(name, value) {

    if (!INVOCATION.has(name)) throw new Error(`${name} cannot be written`);
    process.env[name] = String(value);
}


/* a variable a configuration file names: ${NAME} placeholders */
function reference(name) {

    return typeof name === "string" && /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) ? process.env[name] : undefined;
}


module.exports = {
    INVOCATION,
    PLATFORM,
    read,
    write,
    reference
};
