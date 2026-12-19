"use strict";

/*
|--------------------------------------------------------------------------
| System terminal routes
|--------------------------------------------------------------------------
|
|   GET    /api/terminal               the open terminals and the PTY mode
|   GET    /api/terminal?projectId=…   only that project and the global capacity flag
|   POST   /api/terminal               open one {cols, rows, projectId} in that project's files
|   GET    /api/terminal/:id/stream    SSE: scrollback snapshot, output, exit
|   POST   /api/terminal/:id/input     {data} keystrokes / paste
|   POST   /api/terminal/:id/resize    {cols, rows}
|   DELETE /api/terminal/:id           end the shell
|
| Admin token only, and only while CONSOLE_TERMINAL_ENABLED is on.
| Called in order by ServerImplementation; returns true once answered.
*/

const core = require("../../../agent");
const { readBody } = require("../RequestBody");
const { sendJson } = require("../Response");

const SESSION_ID = /^[a-f0-9]{16}$/;


async function jsonBody(req, maxBytes) {
    try {
        const body = await readBody(req, { maxBytes });
        return body && typeof body === "object" && !Array.isArray(body) ? body : {};
    } catch (error) {
        throw Object.assign(new Error(error.message), {
            status: /too large/.test(error.message) ? 413 : 400
        });
    }
}


// Audit only the administrative effect boundary, not terminal I/O or reads.
// Opening a session and submitting a stop do not prove process liveness or exit.
function auditLifecycle(shared, request, tool, projectId, outcome) {
    core.AuditLog.recordAudit(shared.logs, {
        tool, decision: "allow", risk: "high",
        project_id: projectId ? core.EventRedactor.maskText(projectId) : null
    }, { actor: request.passwordSessionAuthenticated ? "Console password session" : "Console admin credential", outcome });
}


module.exports = async function TerminalRoutes(shared, request) {

    const { pathname, req, res, url } = request;

    if (pathname !== "/api/terminal" && !pathname.startsWith("/api/terminal/")) {
        return false;
    }

    if (request.requireAdmin()) return true;

    const { runtime, terminals } = shared;

    if (!runtime.settings.get("CONSOLE_TERMINAL_ENABLED")) {
        sendJson(res, 403, { error: "The system terminal is disabled (CONSOLE_TERMINAL_ENABLED=false)." });
        return true;
    }

    try {

        if (pathname === "/api/terminal") {

            if (req.method === "GET") {
                if (url.searchParams.has("projectId")) {
                    const projectIds = url.searchParams.getAll("projectId");
                    const projectId = projectIds[0];
                    if (projectIds.length !== 1 || !/^[a-z0-9][a-z0-9._-]{0,127}(?![\s\S])/i.test(projectId)) {
                        sendJson(res, 400, { error: "Select one exact project for Terminal." });
                        return true;
                    }
                    shared.projectRoot(projectId); // A missing project must not use the workspace default.
                    const sessions = terminals.list();
                    const maximum = terminals.maxSessions();
                    res.setHeader("Cache-Control", "no-store");
                    sendJson(res, 200, { mode: terminals.mode(), project_id: projectId, max_sessions: maximum,
                        capacityReached: sessions.filter(session => !session.exited).length >= maximum,
                        sessions: sessions.filter(session => session.project_id === projectId).map(({ cwd, ...session }) => session) });
                    return true;
                }
                sendJson(res, 200, {
                    mode: terminals.mode(),
                    shell: terminals.shell,
                    cwd: terminals.cwd,
                    max_sessions: terminals.maxSessions(),
                    sessions: terminals.list()
                });
                return true;
            }

            if (req.method === "POST") {
                const body = await jsonBody(req, 4096);
                /* Resolve scope first, before claiming an administrative effect reached the adapter. */
                const cwd = shared.projectRoot(body.projectId);
                let session;
                try {
                    session = terminals.create({ ...body, cwd });
                } catch (error) {
                    auditLifecycle(shared, request, "console_terminal_open", body.projectId, error.status === 409 ? "refused" : "failed");
                    throw error;
                }
                auditLifecycle(shared, request, "console_terminal_open", session.project_id, "accepted");
                sendJson(res, 201, { session });
                return true;
            }

            sendJson(res, 405, { error: "method not allowed" });
            return true;
        }

        const [, , , id, action, extra] = pathname.split("/");

        if (!SESSION_ID.test(id || "") || extra !== undefined) {
            sendJson(res, 404, { error: "unknown terminal" });
            return true;
        }

        const session = terminals.get(id);
        if (!session) {
            sendJson(res, 404, { error: "unknown terminal" });
            return true;
        }

        if (action === undefined && req.method === "DELETE") {
            const wasExited = Boolean(session.exited);
            let requested;
            try { requested = terminals.kill(id); }
            catch (error) {
                auditLifecycle(shared, request, "console_terminal_stop", session.projectId, "failed");
                throw error;
            }
            auditLifecycle(shared, request, "console_terminal_stop", session.projectId,
                requested ? (wasExited ? "cleared" : "requested") : "failed");
            sendJson(res, 200, { ok: true });
            return true;
        }

        if (action === "stream" && req.method === "GET") {
            terminals.attach(id, req, res);
            return true;
        }

        if (action === "input" && req.method === "POST") {
            const body = await jsonBody(req, 512 * 1024);
            terminals.write(id, body.data);
            sendJson(res, 200, { ok: true });
            return true;
        }

        if (action === "resize" && req.method === "POST") {
            const body = await jsonBody(req, 4096);
            sendJson(res, 200, terminals.resize(id, body.cols, body.rows));
            return true;
        }

        sendJson(res, action === undefined || ["stream", "input", "resize"].includes(action) ? 405 : 404, {
            error: action === undefined || ["stream", "input", "resize"].includes(action) ? "method not allowed" : "unknown terminal route"
        });
        return true;

    } catch (error) {
        if (!error.status && shared.logs) {
            shared.logs.error("server", "Unexpected Terminal request failure.");
        }
        sendJson(res, error.status || 500, { error: error.message });
        return true;
    }
};
