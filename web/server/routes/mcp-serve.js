"use strict";

/*
|--------------------------------------------------------------------------
| /mcp: this console as an MCP server (roadmap P4-11)
|--------------------------------------------------------------------------
|
|   POST   /mcp    one JSON-RPC message (or a batch); a JSON answer, or
|                  202 for a notification
|   GET    /mcp    405: no server-initiated stream is offered
|   DELETE /mcp    ends a session (always accepted)
|
| The caller authenticates with a console token in the Authorization
| header (never a cookie or a query string, so a browser cannot be made
| to call it): the master token reaches every project, a project token
| (CONSOLE_TOKENS) only its own, with its own read / write permissions.
| A request carrying a foreign Origin is refused (DNS rebinding).
|
| The tools themselves are agent/mcp/McpServerHost.js; this file is the
| adapter onto the console's projects, task runner and conversations.
|
| Workspace tools (McpWorkspaceTools.js): the runtime's own file, search,
| git and process tools run for the caller in the project it names, with
| that project's boundary. Reading needs project:read, changing files
| project:write, commands the admin token (a shell reaches past any
| project); MCP_SERVE_WORKSPACE_TOOLS caps the set. The direct path has
| no approval exchange, so only a definite policy allow can execute.
*/

const core = require("../../../agent");
const crypto = require("crypto");

const { sendJson } = require("../Response");
const { readBody } = require("../RequestBody");
const { sameOrigin } = require("../Middleware");
const consoleAuth = core.ConsoleAuth;
const { createHandler } = core.McpServerHost;
const workspaceTools = core.McpWorkspaceTools;
const { maskDeep } = core.EventRedactor;

const EXTERNAL_AGENT = "external_mcp";


function httpError(status, message) {

    return Object.assign(new Error(message), { status });
}


function createAdapter(shared, claims) {

    const {
        projectQueue,
        projectSlotBusy,
        runtime,
        slotView,
        startTask,
        toolRuntime,
        logs,
        announcePlan
    } = shared;

    const registry = () => runtime.projects.registry();
    const running = new Map();

    function allow(projectId, permission) {

        const decision = consoleAuth.authorize(claims, { projectId, permission });

        if (!decision.ok) {
            throw httpError(decision.status || 403, decision.error || "this token may not use that project");
        }
    }

    const accessLevel = () => workspaceTools.level(runtime.settings.get("MCP_SERVE_WORKSPACE_TOOLS"));
    const isAdmin = () => consoleAuth.authorizeAdmin(claims).ok;
    const canWrite = () => (claims.permissions || []).includes("project:write");

    /* what this token could use at all: commands only for the admin token */
    function usableGroup(group) {
        if (group === "exec") return isAdmin();
        if (group === "write") return canWrite();
        return group === "read";
    }

    function log(level, message, details) {
        try {
            logs && logs.record(level, "mcp", message, details);
        } catch {
            /* the log is a courtesy, never the call's outcome */
        }
    }

    const adapter = {

        async listProjects() {

            const all = registry().list();

            return consoleAuth.visibleProjects(claims, all).map(project => ({
                id: project.id,
                name: project.name || project.id,
                running: Boolean(projectSlotBusy(project.id))
            }));
        },

        async resolveProject(idOrName) {

            const wanted = String(idOrName || "").trim();

            if (!wanted) throw httpError(400, "name the project (project)");

            let record = null;

            try {
                record = registry().get(wanted);
            } catch {
                record = consoleAuth.visibleProjects(claims, registry().list()).find(project => project.name === wanted) || null;
            }

            if (!record) throw httpError(404, `there is no project "${wanted}" for this token; list_projects shows the ones there are`);

            allow(record.id, "project:read");

            return record.id;
        },

        async runTask(projectId, task, { planFirst = false } = {}) {

            allow(projectId, "project:write");

            const projectAccess = core.RunProjectAccess.fromClaims(claims, projectId);
            const runFlags = planFirst ? { planMode: true } : {};

            if (projectSlotBusy(projectId)) {

                if (!projectQueue.enabled()) {
                    throw httpError(409, `project ${projectId} already has a run in progress`);
                }

                const item = projectQueue.add(projectId, task, { runFlags, projectAccess });

                return { accepted: true, queued: true, queued_message: item.id || null, project_id: projectId };
            }

            const admission =
                runtime.runScheduler && typeof runtime.runScheduler.admit === "function"
                    ? runtime.runScheduler.admit(projectId)
                    : { decision: "start", ticket: null };

            if (admission.decision === "reject") {
                throw httpError(429, "run queue is full");
            }

            const work = startTask(task, {
                projectId,
                runFlags,
                schedulerTicket: admission.ticket,
                projectAccess
            }).catch(core.LogStore.logs.failed("mcp", "a task started over MCP failed"));

            running.set(projectId, work);

            return { accepted: true, queued: admission.decision === "queue", project_id: projectId };
        },

        async waitFor(projectId, ms) {

            const work = running.get(projectId);
            let timer;

            if (work) {
                await Promise.race([
                    work,
                    new Promise(resolve => { timer = setTimeout(resolve, ms); })
                ]);
                clearTimeout(timer);
            }

            const status = slotView(projectId);

            return status.status === "running"
                ? { ...status, note: "still running; follow it with task_status" }
                : status;
        },

        async status(projectId) {

            allow(projectId, "project:read");

            return slotView(projectId);
        },

        /* agent_logs: the process log, newest first; a project token sees its project only */
        async logs(projectId, filter = {}) {

            if (projectId) allow(projectId, "project:read");
            else if (!isAdmin()) throw httpError(400, "name the project (project); only the admin token reads the whole log");

            const store = logs || core.LogStore.logs;
            const limit = Math.min(Math.max(Number(filter.limit) || 100, 1), 500);
            const all = store.list({
                level: filter.level,
                source: filter.source,
                q: filter.contains,
                after: filter.after_id
            });

            /* records with no project_id (model routing, server) are shown to the admin token only */
            const visible = all.filter(entry =>
                projectId
                    ? entry.project_id === projectId || (!entry.project_id && isAdmin())
                    : true);

            const picked = visible.slice(-limit).reverse();

            return { project_id: projectId, count: picked.length, matched: visible.length, logs: maskDeep(picked) };
        },

        /* session_history: the project's saved conversations, or one of them */
        async sessionHistory(projectId, options = {}) {

            allow(projectId, "project:read");

            const store = shared.sessions;
            if (!store) throw httpError(501, "saved conversations are not available on this server");

            const context = runtime.resolveRunProjectContext({ projectId });
            const root = context && context.dataRoot ? context.dataRoot : undefined;
            const clipText = (value, max) => {
                const text = typeof value === "string" ? value : value === undefined || value === null ? "" : JSON.stringify(value);
                return text.length > max ? `${text.slice(0, max)}… (${text.length - max} more chars)` : text;
            };

            if (!options.session_id) {

                const limit = Math.min(Math.max(Number(options.limit) || 20, 1), 500);
                const listed = (store.listSessions(root) || [])
                    .slice()
                    .sort((left, right) => String(right.updated_at || "").localeCompare(String(left.updated_at || "")));

                return {
                    project_id: projectId,
                    count: Math.min(listed.length, limit),
                    total: listed.length,
                    sessions: listed.slice(0, limit).map(item => ({
                        id: item.id,
                        title: item.title || null,
                        status: item.status || null,
                        turns: item.turns ?? null,
                        messages: item.messages ?? item.message_count ?? null,
                        created_at: item.created_at || null,
                        updated_at: item.updated_at || null
                    }))
                };
            }

            const id = String(options.session_id);
            const live = shared.state && shared.state.session && shared.state.session.id === id && shared.state.session.project_id === projectId
                ? shared.state.session
                : null;
            const session = live || store.loadSession(id, root);

            if (!session) throw httpError(404, `there is no saved conversation "${id}" in project ${projectId}`);

            const limit = Math.min(Math.max(Number(options.limit) || 50, 1), 500);
            const messages = Array.isArray(session.messages) ? session.messages : [];
            const events = Array.isArray(session.events) ? session.events : [];

            const result = {
                project_id: projectId,
                session: {
                    id: session.id,
                    title: session.title || null,
                    status: session.status || null,
                    turns: session.turns ?? null,
                    created_at: session.created_at || null,
                    updated_at: session.updated_at || null,
                    message_count: messages.length,
                    event_count: events.length,
                    messages: messages.slice(-limit).map(message => ({
                        role: message.role,
                        kind: message.kind || null,
                        turn_id: message.turn_id || null,
                        scope: message.scope || message.agent || null,
                        iteration: message.iteration ?? null,
                        model: message.model || null,
                        at: message.at || message.timestamp || message.created_at || null,
                        text: clipText(message.content ?? message.text ?? "", 4000),
                        ...(Array.isArray(message.tool_calls) && message.tool_calls.length ? { tool_calls: message.tool_calls.length } : {})
                    }))
                }
            };

            if (options.include_events === true) {
                result.session.events = events.slice(-limit).map(event => ({
                    type: event.type,
                    turn_id: event.turn_id || null,
                    at: event.at || event.timestamp || null,
                    data: clipText(event, 1000)
                }));
            }

            return maskDeep(result);
        },

        isWorkspaceTool(name) {

            return Boolean(toolRuntime && workspaceTools.groupOf(name));
        },

        workspaceTools() {

            if (!toolRuntime || typeof toolRuntime.executeTool !== "function") return [];

            return workspaceTools
                .descriptors(accessLevel())
                .filter(tool => usableGroup(workspaceTools.groupOf(tool.name)));
        },

        async callWorkspaceTool(name, rawArgs = {}) {

            const { project, ...args } = rawArgs && typeof rawArgs === "object" ? rawArgs : {};
            const group = workspaceTools.groupOf(name);

            if (!group || !workspaceTools.offered(accessLevel()).includes(name)) {
                throw httpError(403, `${name} is not offered (MCP_SERVE_WORKSPACE_TOOLS=${accessLevel()})`);
            }

            if (group === "exec" && !isAdmin()) {
                throw httpError(403, `${name} runs commands on the server and needs the admin (console) token`);
            }

            /* the project: named, the token's only one, or the default */
            let projectId = null;
            let projectContext = null;
            let isDefault = false;

            if (project !== undefined && project !== null && String(project).trim()) {
                projectId = await adapter.resolveProject(project);
                projectContext = runtime.resolveRunProjectContext({ projectId });
            } else {
                const visible = await adapter.listProjects();
                if (visible.length === 1) {
                    projectId = visible[0].id;
                    projectContext = runtime.resolveRunProjectContext({ projectId });
                } else if (claims.master) {
                    projectContext = runtime.resolveRunProjectContext({});
                    projectId = projectContext ? projectContext.projectId || projectContext.id || null : null;
                    isDefault = true;
                } else {
                    throw httpError(400, "name the project (project); list_projects shows the ones this token may use");
                }
            }

            if (projectId) allow(projectId, group === "read" ? "project:read" : "project:write");

            const evaluation =
                runtime.policyEngine && typeof runtime.policyEngine.evaluate === "function"
                    ? runtime.policyEngine.evaluate(name, args, EXTERNAL_AGENT, { root: projectContext && projectContext.workspaceRoot })
                    : null;

            const summary = workspaceTools.describeCall(name, args);

            /* P2-04: what an external agent changes or runs is audited like the agent's own calls */
            const actor = `external agent (${claims.master ? "admin" : "project"} token)`;
            const audit = outcome => group !== "read" || outcome === "refused"
                ? core.AuditLog.recordAudit(logs, { ...(evaluation || {}), tool: name, project_id: projectId }, { actor, outcome })
                : null;

            if (evaluation?.decision !== "allow") {
                const reason = evaluation?.decision === "require_approval"
                    ? "approval required; use the console's approval-capable workflow"
                    : evaluation?.reason || "no explicit policy allow";
                audit("refused");
                log("warn", `external agent refused by policy: ${summary}`, { tool: name, project_id: projectId, reason });
                throw httpError(403, `policy refused ${name}: ${reason}`);
            }

            const context = projectContext
                ? { agent: EXTERNAL_AGENT, projectId: projectId || undefined, projectContext }
                : { agent: EXTERNAL_AGENT };

            try {
                const result = await toolRuntime.executeTool(name, args, context);
                audit("done");
                log("info", `external agent: ${summary}`, { tool: name, project_id: projectId });
                if ((name === "plan_set" || name === "plan_update") && typeof announcePlan === "function") {
                    announcePlan(projectId, { isDefault });
                }
                return maskDeep(result);
            } catch (error) {
                audit("failed");
                log("warn", `external agent failed: ${summary}: ${error.message}`, { tool: name, project_id: projectId });
                throw httpError(error.status || 400, error.message);
            }
        }
    };

    return adapter;
}


module.exports = async function McpServeRoutes(shared, request) {

    const { pathname, req, res, claims, trustedProxy } = request;

    if (pathname !== "/mcp" && pathname !== "/mcp/") {
        return false;
    }

    const { runtime } = shared;

    if (runtime.settings.get("MCP_SERVE_ENABLED") === false) {
        sendJson(res, 404, { error: "this console does not serve MCP (MCP_SERVE_ENABLED=false)" });
        return true;
    }

    /* X-Forwarded-Host counts only from a proxy listed in TRUSTED_PROXIES,
       exactly as for the console API; anyone else could forge it */
    if (!sameOrigin(req.headers.origin, req.headers.host, trustedProxy ? req.headers["x-forwarded-host"] : null)) {
        sendJson(res, 403, { error: "cross-origin MCP request refused" });
        return true;
    }

    const bearer =
        typeof req.headers.authorization === "string" &&
        /^Bearer\s+\S+/i.test(req.headers.authorization);

    if (!bearer || !claims) {
        res.setHeader("www-authenticate", "Bearer realm=\"structured-ai\"");
        sendJson(res, 401, { error: "an MCP client needs a console or project token: Authorization: Bearer <token>" });
        return true;
    }

    if (req.method === "GET") {
        res.setHeader("allow", "POST, DELETE");
        sendJson(res, 405, { error: "this server offers no event stream; POST JSON-RPC messages" });
        return true;
    }

    if (req.method === "DELETE") {
        res.writeHead(204);
        res.end();
        return true;
    }

    if (req.method !== "POST") {
        sendJson(res, 405, { error: "POST JSON-RPC messages to /mcp" });
        return true;
    }

    let message;

    try {
        message = await readBody(req);
    } catch (error) {
        sendJson(res, 400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: error.message } });
        return true;
    }

    const answer = await createHandler(createAdapter(shared, claims))(message);

    if (message && message.method === "initialize") {
        res.setHeader("mcp-session-id", crypto.randomBytes(16).toString("hex"));
    }

    if (answer === null) {
        res.writeHead(202);
        res.end();
        return true;
    }

    sendJson(res, 200, answer);
    return true;
};

