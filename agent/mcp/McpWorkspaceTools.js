"use strict";

/*
|--------------------------------------------------------------------------
| The workspace over MCP: an external agent works in a project directly
|--------------------------------------------------------------------------
|
| Next to run_task (hand a task to this runtime's own agent), the /mcp
| server can lend an external agent (Claude Code, Cursor, Codex, ...) the
| project itself: its files, a search, git, and commands on the server.
| The tools ARE the runtime's own tools — the same implementations, path
| boundary, sandbox and output masking the built-in agent gets — under the
| same names and schemas, each with an optional `project` argument.
|
|   read    files, search, git status / diff / log, the plan  project:read
|   write   write, edit, patch, move, delete, git add/commit,
|           the plan: replace it (plan_set), add steps and change
|           statuses (plan_update)                            project:write
|   exec    commands and background processes on the server admin token
|
| MCP_SERVE_WORKSPACE_TOOLS caps what is offered (off, read, write, full).
| Approval is the calling client's: Claude Code and the others ask their
| user before an MCP tool runs, so a second prompt here would only stall
| the call; the policy's deny rules still refuse what they refuse.
|--------------------------------------------------------------------------
*/

const fs = require("fs");
const path = require("path");


const GROUPS = Object.freeze({
    read: [
        "fs_read", "fs_read_many", "fs_list", "fs_tree", "fs_stat",
        "search_start", "search_get",
        "git_status", "git_diff", "git_log",
        "plan_get"
    ],
    write: [
        "fs_write", "fs_edit", "apply_patch", "fs_mkdir", "fs_move", "fs_delete",
        "git_add", "git_commit",
        "plan_set", "plan_update"
    ],
    exec: [
        "terminal_exec",
        "process_start", "process_read", "process_write", "process_terminate", "process_list"
    ]
});

const LEVELS = Object.freeze(["off", "read", "write", "full"]);

const LEVEL_GROUPS = Object.freeze({
    off: [],
    read: ["read"],
    write: ["read", "write"],
    full: ["read", "write", "exec"]
});

const DESTRUCTIVE = new Set(["fs_delete", "fs_move", "fs_write", "apply_patch", "terminal_exec", "process_start", "process_terminate"]);

const SCHEMA_DIR = path.join(__dirname, "..", "registry", "tool-schemas");

const PROJECT_ARGUMENT = Object.freeze({
    type: "string",
    description: "Project id or exact name from list_projects. Optional when the token reaches a single project; otherwise the default project."
});


function level(value) {

    return LEVELS.includes(value) ? value : "full";
}


function groupOf(name) {

    return Object.keys(GROUPS).find(group => GROUPS[group].includes(name)) || null;
}


function offered(accessLevel) {

    return LEVEL_GROUPS[level(accessLevel)].flatMap(group => GROUPS[group]);
}


let schemaCache = null;

function schemas() {

    if (schemaCache) return schemaCache;

    schemaCache = new Map();

    for (const file of fs.readdirSync(SCHEMA_DIR).filter(name => name.endsWith(".json"))) {

        const parsed = JSON.parse(fs.readFileSync(path.join(SCHEMA_DIR, file), "utf8"));

        for (const entry of Array.isArray(parsed) ? parsed : []) {
            const fn = entry && entry.function;
            if (fn && fn.name) schemaCache.set(fn.name, fn);
        }
    }

    return schemaCache;
}


/* the MCP descriptors for an access level: the registry's schema plus `project` */
function descriptors(accessLevel) {

    const known = schemas();

    return offered(accessLevel)
        .filter(name => known.has(name))
        .map(name => {

            const fn = known.get(name);
            const parameters = fn.parameters || { type: "object", properties: {} };
            const group = groupOf(name);

            return {
                name,
                description: `${fn.description}${group === "exec" ? " Runs on the structured-ai server, in the project directory." : ""}`,
                inputSchema: {
                    ...parameters,
                    properties: { ...(parameters.properties || {}), project: PROJECT_ARGUMENT }
                },
                annotations: group === "read"
                    ? { readOnlyHint: true }
                    : { readOnlyHint: false, destructiveHint: DESTRUCTIVE.has(name) }
            };
        });
}


/* what the console's log line says about a call, without the payloads */
function describeCall(name, args = {}) {

    const target =
        args.command ||
        args.path ||
        (Array.isArray(args.paths) ? args.paths.join(", ") : "") ||
        args.query ||
        args.process_id ||
        (args.source ? `${args.source} → ${args.destination || ""}` : "") ||
        args.message ||
        "";

    const text = String(target).replace(/\s+/g, " ").trim();

    return text ? `${name} ${text.length > 160 ? `${text.slice(0, 157)}...` : text}` : name;
}


module.exports = { GROUPS, LEVELS, descriptors, describeCall, groupOf, level, offered };
