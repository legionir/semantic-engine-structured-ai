"use strict";

const BestEffort = require("../runtime/BestEffort");

/*
|--------------------------------------------------------------------------
| structured-ai as an MCP server (roadmap P4-11)
|--------------------------------------------------------------------------
|
| Other MCP clients (Claude Desktop, Cursor, VS Code, another agent) can
| hand this runtime a task:
|
|   list_projects   the projects the caller's token may see
|   run_task        start a task in a project (queued behind a running
|                   one); wait_seconds > 0 waits for its answer
|   task_status     the project's current or last run: status, task,
|                   answer, error
|   agent_logs      recent server log records (the console's Logs tab),
|                   newest first, filtered by project, level, source, text
|   session_history the project's saved conversations, or one of them:
|                   its messages (and optionally its events)
|
| createHandler(adapter) answers JSON-RPC messages for one authenticated
| caller; the adapter is the console's (web/server/routes/mcp-serve.js),
| which checks every project against the caller's token (a project token
| reaches only its projects). With MCP_SERVE_WORKSPACE_TOOLS on, the
| adapter also lends the project itself — files, search, git, commands —
| through workspaceTools() / callWorkspaceTool() (McpWorkspaceTools.js).
| Two transports carry it:
|
|   http   POST /mcp on the console (streamable HTTP, JSON answers)
|   stdio  agent mcp-serve — a bridge from stdin/stdout to a running
|          console's /mcp, so a desktop client starts it as a command
|--------------------------------------------------------------------------
*/

const PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];

const SERVER_INFO = { name: "structured-ai", version: "1.0.0" };

const TOOLS = [
    {
        name: "list_projects",
        description: "List the structured-ai projects this token may use, with their ids, names and whether a run is in progress.",
        inputSchema: { type: "object", properties: {}, additionalProperties: false },
        annotations: { readOnlyHint: true }
    },
    {
        name: "run_task",
        description: "Run a task in a structured-ai project: the project's agent works on it in that project's workspace. Returns at once unless wait_seconds is given, in which case it waits (up to 600 seconds) for the final answer.",
        inputSchema: {
            type: "object",
            properties: {
                project: { type: "string", description: "Project id (or exact name) from list_projects." },
                task: { type: "string", description: "What the agent should do." },
                wait_seconds: { type: "integer", minimum: 0, maximum: 600, description: "Wait this long for the answer (0: return at once)." },
                plan_first: { type: "boolean", description: "Plan mode: the agent writes a plan and changes nothing." }
            },
            required: ["project", "task"],
            additionalProperties: false
        }
    },
    {
        name: "task_status",
        description: "The current or last run of a structured-ai project: status (idle, running, done, failed, stopped), the task, its final answer or error, and queued messages.",
        inputSchema: {
            type: "object",
            properties: {
                project: { type: "string", description: "Project id (or exact name) from list_projects." }
            },
            required: ["project"],
            additionalProperties: false
        },
        annotations: { readOnlyHint: true }
    },
    {
        name: "agent_logs",
        description: "Recent structured-ai server log records (what the console's Logs tab shows: failed model requests, model routing fallbacks, retries, run, tool, hook and MCP failures), newest first. A project token sees only its project's records; the admin token also sees records that name no project.",
        inputSchema: {
            type: "object",
            properties: {
                project: { type: "string", description: "Project id (or exact name) from list_projects. Optional for the admin token." },
                level: { type: "string", enum: ["debug", "info", "warn", "error"], description: "Minimum level. Defaults to all." },
                source: { type: "string", description: "Only records from this source (ai, mcp, run, tool, server, ...)." },
                contains: { type: "string", description: "Only records whose text contains this (case-insensitive)." },
                after_id: { type: "integer", minimum: 0, description: "Only records newer than this log id (for paging forward)." },
                limit: { type: "integer", minimum: 1, maximum: 500, description: "How many records (default 100)." }
            },
            additionalProperties: false
        },
        annotations: { readOnlyHint: true }
    },
    {
        name: "session_history",
        description: "A project's saved conversations. Without session_id: the list (id, title, updated, turns). With session_id: that conversation's messages (role, kind, turn, model, text clipped to 4000 chars), newest last, and optionally its events.",
        inputSchema: {
            type: "object",
            properties: {
                project: { type: "string", description: "Project id (or exact name) from list_projects." },
                session_id: { type: "string", description: "A conversation id from the list." },
                limit: { type: "integer", minimum: 1, maximum: 500, description: "How many conversations, or how many of the last messages and events (default 20 conversations, 50 messages)." },
                include_events: { type: "boolean", description: "Also return the conversation's last events (type, turn, time, a clipped payload)." }
            },
            required: ["project"],
            additionalProperties: false
        },
        annotations: { readOnlyHint: true }
    }
];


function rpcError(id, code, message) {

    return { jsonrpc: "2.0", id, error: { code, message } };
}


function toolResult(value, isError = false) {

    return {
        content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value, null, 2) }],
        structuredContent: value && typeof value === "object" ? value : undefined,
        ...(isError ? { isError: true } : {})
    };
}


/*
| adapter: {
|   listProjects()                       → [{id, name, running}]
|   resolveProject(idOrName)             → id (throws {status} when unknown / not allowed)
|   runTask(projectId, task, options)    → {accepted, queued, ...}
|   waitFor(projectId, ms)               → status once the run ends (or the wait does)
|   status(projectId)                    → {status, task, answer, error, ...}
|   logs(projectId|null, filter)         → {count, logs: [...]} (optional)
|   sessionHistory(projectId, options)   → {sessions} | {session} (optional)
|   workspaceTools()                     → extra MCP tool descriptors (optional)
|   callWorkspaceTool(name, args)        → the tool's result (optional)
|   isWorkspaceTool(name)                → a workspace tool, offered or not (optional)
| }
*/
function createHandler(adapter) {

    const workspaceTools = () =>
        typeof adapter.workspaceTools === "function" ? adapter.workspaceTools() : [];

    const workspaceNames = () => new Set(workspaceTools().map(tool => tool.name));

    async function callTool(name, args = {}) {

        if (name === "list_projects") {
            return toolResult({ projects: await adapter.listProjects() });
        }

        if (name === "run_task") {

            const task = typeof args.task === "string" ? args.task.trim() : "";

            if (!task) return toolResult({ error: "task is required" }, true);

            const projectId = await adapter.resolveProject(args.project);
            const started = await adapter.runTask(projectId, task, { planFirst: args.plan_first === true });
            const wait = Math.min(Math.max(Number(args.wait_seconds) || 0, 0), 600);

            if (wait > 0 && started.accepted && !started.queued) {
                const finished = await adapter.waitFor(projectId, wait * 1000);
                return toolResult({ ...started, ...finished, waited: true });
            }

            return toolResult({ ...started, project_id: projectId, how_to_follow: "task_status {project}" });
        }

        if (name === "task_status") {
            const projectId = await adapter.resolveProject(args.project);
            return toolResult(await adapter.status(projectId));
        }

        if (name === "agent_logs") {
            if (typeof adapter.logs !== "function") return toolResult({ error: "logs are not available on this server" }, true);
            const hasProject = args.project !== undefined && args.project !== null && String(args.project).trim() !== "";
            const projectId = hasProject ? await adapter.resolveProject(args.project) : null;
            return toolResult(await adapter.logs(projectId, args));
        }

        if (name === "session_history") {
            if (typeof adapter.sessionHistory !== "function") return toolResult({ error: "saved conversations are not available on this server" }, true);
            const projectId = await adapter.resolveProject(args.project);
            return toolResult(await adapter.sessionHistory(projectId, args));
        }

        /* a workspace tool this caller is not offered still gets the reason from the adapter */
        if (workspaceNames().has(name) || (typeof adapter.isWorkspaceTool === "function" && adapter.isWorkspaceTool(name))) {
            return toolResult(await adapter.callWorkspaceTool(name, args));
        }

        throw Object.assign(new Error(`unknown tool: ${name}`), { code: -32602 });
    }


    /* one JSON-RPC message → its answer (null for a notification) */
    return async function handle(message) {

        if (Array.isArray(message)) {
            const answers = (await Promise.all(message.map(item => handle(item)))).filter(Boolean);
            return answers.length ? answers : null;
        }

        if (!message || message.jsonrpc !== "2.0" || typeof message.method !== "string") {
            return rpcError(message && message.id !== undefined ? message.id : null, -32600, "invalid JSON-RPC request");
        }

        const { id, method, params = {} } = message;
        const notification = id === undefined || id === null;

        if (notification) {
            return null;
        }

        try {

            switch (method) {

                case "initialize": {
                    const asked = params.protocolVersion;
                    return {
                        jsonrpc: "2.0",
                        id,
                        result: {
                            protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
                            capabilities: { tools: { listChanged: false } },
                            serverInfo: SERVER_INFO,
                            instructions: workspaceTools().length
                                ? "structured-ai lends you its projects. list_projects first. Work in a project directly with its tools (fs_*, search_*, git_*, and terminal_exec / process_* when offered); paths are relative to the project root and `project` picks the project. Or hand a whole task to structured-ai's own agent with run_task {project, task}; task_status follows it."
                                : "structured-ai runs tasks in its projects. list_projects first, then run_task {project, task}; task_status follows a run."
                        }
                    };
                }

                case "ping":
                    return { jsonrpc: "2.0", id, result: {} };

                case "tools/list":
                    return { jsonrpc: "2.0", id, result: { tools: [...TOOLS, ...workspaceTools()] } };

                case "tools/call": {
                    try {
                        return { jsonrpc: "2.0", id, result: await callTool(String(params.name || ""), params.arguments || {}) };
                    } catch (error) {
                        if (error.code === -32602) throw error;
                        /* a refused project or a busy one is the tool's answer, not a protocol fault */
                        return { jsonrpc: "2.0", id, result: toolResult({ error: error.message, status: error.status || 500 }, true) };
                    }
                }

                case "resources/list":
                    return { jsonrpc: "2.0", id, result: { resources: [] } };

                case "prompts/list":
                    return { jsonrpc: "2.0", id, result: { prompts: [] } };

                default:
                    return rpcError(id, -32601, `method not found: ${method}`);
            }

        } catch (error) {
            return rpcError(id, Number.isInteger(error.code) ? error.code : -32603, error.message || "internal error");
        }
    };
}


/*
| The stdio bridge: newline-delimited JSON-RPC on stdin/stdout, each
| message posted to a console's /mcp with the token. Used by
| `agent mcp-serve --url http://host:port` (token: --token or
| STRUCTURED_AI_TOKEN / AGENT_CONSOLE_TOKEN).
*/
function runStdioBridge({ url, token, input = process.stdin, output = process.stdout, log = text => process.stderr.write(`${text}\n`) }) {

    const endpoint = new URL(url);

    if (endpoint.pathname === "/" || endpoint.pathname === "") endpoint.pathname = "/mcp";

    let sessionId = null;
    let buffer = "";
    let chain = Promise.resolve();

    const write = message => output.write(`${JSON.stringify(message)}\n`);

    async function forward(message) {

        let response;

        try {
            response = await fetch(endpoint, {
                /* plan P8: a console that stopped answering does not hang the
                   client; an hour leaves room for a long ask_agent run */
                signal: AbortSignal.timeout(60 * 60 * 1000),
                method: "POST",
                headers: {
                    "content-type": "application/json",
                    accept: "application/json, text/event-stream",
                    authorization: `Bearer ${token}`,
                    ...(sessionId ? { "mcp-session-id": sessionId } : {})
                },
                body: JSON.stringify(message)
            });
        } catch (error) {
            if (message.id !== undefined) write(rpcError(message.id, -32603, `structured-ai console unreachable at ${endpoint.origin}: ${error.message}`));
            return;
        }

        sessionId = response.headers.get("mcp-session-id") || sessionId;

        if (response.status === 202 || message.id === undefined) return;

        const text = await response.text();

        if (!response.ok) {
            let reason = text.slice(0, 300);
            reason = (BestEffort.parseJson(text) || {}).error || reason; /* plain text keeps its first 300 characters */
            write(rpcError(message.id, -32603, `structured-ai answered ${response.status}: ${reason}`));
            return;
        }

        try {
            write(JSON.parse(text));
        } catch {
            write(rpcError(message.id, -32603, "structured-ai answered with a body that is not JSON"));
        }
    }

    input.setEncoding && input.setEncoding("utf8");

    input.on("data", chunk => {

        buffer += chunk;

        let newline;

        while ((newline = buffer.indexOf("\n")) !== -1) {

            const line = buffer.slice(0, newline).trim();

            buffer = buffer.slice(newline + 1);

            if (!line) continue;

            let message;

            try {
                message = JSON.parse(line);
            } catch {
                write(rpcError(null, -32700, "parse error"));
                continue;
            }

            /* answers keep the order of the requests */
            chain = chain.then(() => forward(message)).catch(error => log(`mcp-serve: ${error.message}`));
        }
    });

    return new Promise(resolve => input.on("end", () => chain.then(resolve)));
}


module.exports = { PROTOCOL_VERSIONS, SERVER_INFO, TOOLS, createHandler, runStdioBridge };
