"use strict";

/*
|--------------------------------------------------------------------------
| Self-update routes (agent/update)
|--------------------------------------------------------------------------
|
|   GET  /api/update            the running and the latest version, what
|                               blocks an update, the one in progress
|   POST /api/update/check      look for a new version now
|   POST /api/update/apply      {expected_commit, stop_running}: install the approved commit and restart
|   POST /api/update/rollback   {stop_running}: back to the version before
|   POST /api/update/restart    {stop_running}: restart without a change
|   POST /api/update/cancel     stop an update before it restarts
|
| All of it is the admin token's: an update runs new code on this server.
| Every action is an audit entry. Called in order by ServerImplementation.
|
| gate runs right after sign-in: while the server waits to restart, the
| requests that would start new work get 503 (the running tasks, their
| queued messages and corrections still go on).
*/

const core = require("../../../agent");
const { sendJson } = require("../Response");
const { readBody } = require("../RequestBody");

const ACTIONS = new Set(["check", "apply", "rollback", "restart", "cancel"]);
const STARTS_WORK = /^\/api\/(?:tasks|discussion|rewind|queue)$|^\/api\/projects\/[^/]+\/(?:tasks|chat|discussions|rewind|queue)$/;


async function jsonBody(req) {

    try {
        const body = await readBody(req, { maxBytes: 16 * 1024 });
        return body && typeof body === "object" && !Array.isArray(body) ? body : {};
    } catch (error) {
        throw Object.assign(new Error(error.message), { status: /too large/.test(error.message) ? 413 : 400 });
    }
}


function audit(ctx, action, detail, claims) {

    core.AuditLog.recordAudit(ctx.logs, {
        tool: `update_${action}`,
        decision: "allow",
        reason: detail
    }, { actor: claims && claims.master ? "console (admin token)" : "console", outcome: action });
}


module.exports = async function UpdateRoutes(ctx, request) {

    const { claims, pathname, req, requireAdmin, res } = request;
    const updater = ctx.updater;

    if (pathname === "/api/update" && req.method === "GET") {

        if (requireAdmin()) return true;

        sendJson(res, 200, updater.view());
        return true;
    }

    const match = /^\/api\/update\/([a-z]+)$/.exec(pathname);

    if (!match || !ACTIONS.has(match[1]) || req.method !== "POST") return false;

    if (requireAdmin()) return true;

    const action = match[1];
    const body = await jsonBody(req);

    if (action === "check") {
        sendJson(res, 200, await updater.check());
        return true;
    }

    if (action === "cancel") {
        const result = updater.cancel();
        if (result.cancelled) audit(ctx, "cancel", "update cancelled before the restart", claims);
        sendJson(res, result.cancelled ? 200 : 409, result.cancelled ? updater.view() : { error: result.error });
        return true;
    }

    try {
        const view = updater.begin(action === "apply" ? "update" : action, {
            stopRunning: body.stop_running === true,
            expectedCommit: body.expected_commit
        });
        const job = view.job;
        audit(ctx, action, action === "apply" ? `job ${job.id}, approved commit ${job.selected_commit}${job.stop_running ? ", stopping the running tasks" : ""}` : action, claims);
        sendJson(res, 202, view);
    } catch (error) {
        sendJson(res, error.status || 500, { error: error.message });
    }

    return true;
};


module.exports.gate = async function UpdateGate(ctx, request) {

    const { pathname, req, res } = request;

    if (req.method !== "POST" || !STARTS_WORK.test(pathname) || !ctx.updater?.refuses({})) return false;

    sendJson(res, 503, { error: "the server is restarting for an update: new tasks start again in a minute", code: "UPDATING" });
    return true;
};


module.exports.STARTS_WORK = STARTS_WORK;
