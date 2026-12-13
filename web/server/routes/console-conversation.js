"use strict";

/*
|--------------------------------------------------------------------------
| The console's own conversation: queue and rewind
|--------------------------------------------------------------------------
|
| The conversation with no project (the default workspace) takes the same
| actions as a project's (routes/project-conversation.js):
|
|   GET    /api/queue              the messages waiting for the next turn
|   DELETE /api/queue              clear it
|   POST   /api/queue/resume       resume a queue a Stop paused
|   PATCH  /api/queue/:itemId      edit a waiting message
|   DELETE /api/queue/:itemId      drop one
|   POST   /api/rewind             edit or delete a sent message: the
|                                  conversation goes back to just before
|                                  it, and an edit runs the new words;
|                                  restore_files (admin) also puts back
|                                  the files those turns changed (P5-05)
|
| Called in order by the console's request handler (ServerImplementation).
| It returns true once it has answered the request, false when the request
| is not one of its routes.
*/

const { RunProjectAccess } = require("../../../agent");
const { sendJson } = require("../Response");
const { readBody } = require("../RequestBody");


function messageText(body) {

    const value =
        typeof body.text === "string"
            ? body.text
            : typeof body.task === "string"
                ? body.task
                : "";

    return value.trim();
}


/*
| Rewinds a conversation (projectId null: the console's own) and, when the
| body carries new words, runs them as the next turn. Shared with the
| project route (POST /api/projects/:id/rewind).
*/
async function rewindAndRun(shared, res, projectId, body, projectAccess) {

    const { conversationRewind, requestReasoningEffort, requestRunFlags, startTask } = shared;

    const text = messageText(body);
    let reasoningEffort;
    let runFlags;

    try {
        reasoningEffort = requestReasoningEffort(body);
        runFlags = requestRunFlags(body);
    } catch (error) {
        sendJson(res, error.status || 400, { error: error.message });
        return true;
    }

    let result;

    try {
        /* P5-05: the files the removed turns changed come back first */
        const files = body.restore_files === true
            ? await conversationRewind.restoreFiles(projectId, body.turn_id, { force: body.force === true })
            : null;

        result = { ...conversationRewind.rewind(projectId, body.turn_id), ...(files ? { files } : {}) };
    } catch (error) {
        sendJson(res, error.status || (error.restore_incomplete || error.code === "NOT_A_REPOSITORY" ? 409 : 400), {
            error: error.message,
            ...(error.code ? { code: error.code } : {}),
            ...(error.conflicts ? { conflicts: error.conflicts } : {}),
            ...(error.restored_runs ? { restored_runs: error.restored_runs, restore_incomplete: error.restore_incomplete } : {}),
            ...(projectId ? { project_id: projectId } : {})
        });
        return true;
    }

    if (text === "") {
        sendJson(res, 200, { ...result, started: false, ...(projectId ? { project_id: projectId } : {}) });
        return true;
    }

    startTask(text, { ...(projectId ? { projectId } : {}), reasoningEffort, runFlags, projectAccess }).catch(error => {
        shared.logs?.error("task", error?.message || "edited message failed to run", {
            ...(projectId ? { project_id: projectId } : {}),
            status: error?.status || 500
        });
    });

    sendJson(res, 202, { ...result, started: true, accepted: true, ...(projectId ? { project_id: projectId } : {}) });
    return true;
}


module.exports = async function ConsoleConversationRoutes(shared, request) {

    const { projectQueue, startTask, state } = shared;

    const { pathname, req, requireUnscoped, res } = request;
    const projectAccess = RunProjectAccess.fromClaims(request.claims, null);

    const isQueue = pathname === "/api/queue" || pathname.startsWith("/api/queue/");

    if (!isQueue && pathname !== "/api/rewind") {
        return false;
    }

    if (pathname === "/api/rewind") {

        if (req.method !== "POST") {
            return false;
        }

        if (requireUnscoped("project:write")) {
            return true;
        }

        const body = await readBody(req);

        /* restoring files rewrites them: admin only, like a snapshot revert */
        if (body && body.restore_files === true && request.requireAdmin()) {
            return true;
        }

        return rewindAndRun(shared, res, null, body, projectAccess);
    }

    if (pathname === "/api/queue" && req.method === "GET") {

        if (requireUnscoped("project:read")) {
            return true;
        }

        sendJson(res, 200, projectQueue.view(null));
        return true;
    }

    if (requireUnscoped("project:write")) {
        return true;
    }

    if (pathname === "/api/queue" && req.method === "DELETE") {

        const dropped = projectQueue.clear(null);

        sendJson(res, 200, { ...projectQueue.view(null), dropped });
        return true;
    }

    if (pathname === "/api/queue/resume" && req.method === "POST") {

        projectQueue.setPaused(null, false);

        /* an idle console starts the first waiting message */
        let started = false;

        if (state.status !== "running") {

            const next = projectQueue.takeNext(projectQueue.holderOf(null), { turnEnded: false });

            if (next) {
                started = true;
                startTask(next.text, { reasoningEffort: next.reasoningEffort, runFlags: next.runFlags, projectAccess: next.projectAccess || projectAccess, kind: next.kind, fromQueue: true }).catch(error => {
                    shared.logs?.error("task", error?.message || "queued task failed", { status: error?.status || 500 });
                });
            }
        }

        sendJson(res, 200, { ...projectQueue.view(null), started });
        return true;
    }

    const item = /^\/api\/queue\/([^/]+)$/.exec(pathname);

    if (!item || (req.method !== "PATCH" && req.method !== "DELETE")) {
        return false;
    }

    let itemId;

    try {
        itemId = decodeURIComponent(item[1]);
    } catch {
        sendJson(res, 400, { error: "malformed queue item id" });
        return true;
    }

    if (req.method === "DELETE") {

        if (!projectQueue.remove(null, itemId)) {
            sendJson(res, 404, { error: `no queued message ${itemId}` });
            return true;
        }

        sendJson(res, 200, projectQueue.view(null));
        return true;
    }

    const text = messageText(await readBody(req));

    if (text === "") {
        sendJson(res, 400, { error: "text is required" });
        return true;
    }

    const edited = projectQueue.edit(null, itemId, text, projectAccess);

    if (!edited) {
        sendJson(res, 404, { error: `no queued message ${itemId}` });
        return true;
    }

    sendJson(res, 200, { ...projectQueue.view(null), item: edited });
    return true;
};


module.exports.rewindAndRun = rewindAndRun;
