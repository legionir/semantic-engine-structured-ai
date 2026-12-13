"use strict";

/*
|--------------------------------------------------------------------------
| Scheduled jobs (roadmap P5-07)
|--------------------------------------------------------------------------
|
|   GET    /api/schedules                 the jobs this token may see, with
|                                         their next run and history
|   POST   /api/schedules                 create one (admin)
|   PATCH  /api/schedules/:id             change it, or switch it on/off (admin)
|   DELETE /api/schedules/:id             delete it (admin)
|   POST   /api/schedules/:id/run         run it now (project:write)
|   POST   /api/schedules/:id/webhook     {enabled}: a new secret, shown once (admin)
|   POST   /hooks/schedules/:id           run it from GitHub / CI: no console
|                                         token, the body's HMAC-SHA256 with
|                                         the job's secret in X-Hub-Signature-256
|                                         (or X-Signature-256) is the credential
|
| A job runs with its own approval policy, so creating or changing one is
| an admin action and an audit entry. The webhook path is outside /api on
| purpose: it carries no Origin and no token, only its signature.
*/

const core = require("../../../agent");
const consoleAuth = core.ConsoleAuth;
const Store = core.ScheduleStore;
const { sendJson } = require("../Response");

const JOB_PATH = /^\/api\/schedules\/([^/]+)(?:\/(run|webhook))?$/;
const HOOK_PATH = /^\/hooks\/schedules\/([^/]+)$/;
const LIMITS = Object.freeze({ body: 64 * 1024, hook: 1024 * 1024 });


/* the raw body (the webhook signs its exact bytes) */
function rawBody(req, maxBytes) {

    return new Promise((resolve, reject) => {
        const chunks = [];
        let size = 0;
        req.on("data", chunk => {
            size += chunk.length;
            if (size > maxBytes) {
                req.destroy();
                reject(Object.assign(new Error("request body is too large"), { status: 413 }));
                return;
            }
            chunks.push(chunk);
        });
        req.on("end", () => resolve(Buffer.concat(chunks)));
        req.on("error", reject);
    });
}


async function jsonBody(req) {

    const text = (await rawBody(req, LIMITS.body)).toString("utf8").trim();

    if (!text) return {};

    try {
        const value = JSON.parse(text);
        return value && typeof value === "object" && !Array.isArray(value) ? value : {};
    } catch {
        throw Object.assign(new Error("request body is not valid JSON"), { status: 400 });
    }
}


function knownProject(ctx, id) {

    return ctx.runtime.projects.registry().list().some(project => project.id === id);
}


function audit(ctx, action, job, claims) {

    core.AuditLog.recordAudit(ctx.logs, {
        tool: `schedule_${action}`,
        decision: "allow",
        reason: `"${job.name}" ${job.cron} (${job.timezone}), approval ${job.approval.mode}/${job.approval.threshold}`,
        project_id: job.project_id
    }, { actor: claims && claims.master ? "console (admin token)" : "console", outcome: action });
}


module.exports = async function ScheduleRoutes(ctx, request) {

    const { claims, pathname, refuse, req, requireAdmin, res } = request;
    const scheduler = ctx.scheduler;

    const hook = HOOK_PATH.exec(pathname);

    if (hook && req.method === "POST") {

        const job = Store.get(decodeURIComponent(hook[1]));
        const body = await rawBody(req, LIMITS.hook);
        const signature = req.headers["x-hub-signature-256"] || req.headers["x-signature-256"];

        /* one answer for a missing job and a bad signature: nothing to probe */
        if (!job || !Store.verifySignature(job, body, signature)) {
            sendJson(res, 401, { error: "invalid signature" });
            return true;
        }

        if (job.enabled === false) {
            sendJson(res, 409, { error: "the job is switched off" });
            return true;
        }

        const prior = Store.claimDelivery(job.id, signature);
        if (prior) {
            sendJson(res, 202, prior);
            return true;
        }
        const result = scheduler.fire(job, "webhook");
        Store.recordDeliveryResult(job.id, signature, result);
        sendJson(res, 202, result);
        return true;
    }

    if (pathname === "/api/schedules" && req.method === "GET") {

        if (refuse(consoleAuth.authorize(claims, { permission: "project:read" }))) return true;

        const jobs = Store.list().filter(job => consoleAuth.authorize(claims, { projectId: job.project_id, permission: "project:read" }).ok);

        sendJson(res, 200, {
            jobs: jobs.map(job => scheduler.view(job)),
            timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
            can_edit: consoleAuth.authorizeAdmin(claims).ok
        });
        return true;
    }

    if (pathname === "/api/schedules" && req.method === "POST") {

        if (requireAdmin()) return true;

        const input = await jsonBody(req);

        if (!knownProject(ctx, input.project_id)) {
            sendJson(res, 400, { error: `no project "${input.project_id}"` });
            return true;
        }

        const job = Store.create(input, { createdBy: "console" });

        audit(ctx, "create", job, claims);
        sendJson(res, 201, { job: scheduler.view(job) });
        return true;
    }

    const match = JOB_PATH.exec(pathname);

    if (!match) return false;

    const id = decodeURIComponent(match[1]);
    const action = match[2] || null;
    const job = Store.get(id);

    if (!job) {
        sendJson(res, 404, { error: `no scheduled job "${id}"` });
        return true;
    }

    if (action === "run" && req.method === "POST") {

        if (refuse(consoleAuth.authorize(claims, { projectId: job.project_id, permission: "project:write" }))) return true;

        sendJson(res, 202, scheduler.fire(job, "manual", { projectAccess: core.RunProjectAccess.fromClaims(claims, job.project_id) }));
        return true;
    }

    if (action === "webhook" && req.method === "POST") {

        if (requireAdmin()) return true;

        const { enabled } = await jsonBody(req);
        const secret = Store.setWebhook(id, enabled === true);

        audit(ctx, enabled === true ? "webhook_on" : "webhook_off", job, claims);
        sendJson(res, 200, { enabled: Boolean(secret), secret, path: `/hooks/schedules/${encodeURIComponent(id)}` });
        return true;
    }

    if (!action && req.method === "PATCH") {

        if (requireAdmin()) return true;

        const input = await jsonBody(req);

        if (input.project_id !== undefined && !knownProject(ctx, input.project_id)) {
            sendJson(res, 400, { error: `no project "${input.project_id}"` });
            return true;
        }

        const updated = Store.update(id, input);

        audit(ctx, "update", updated, claims);
        sendJson(res, 200, { job: scheduler.view(updated) });
        return true;
    }

    if (!action && req.method === "DELETE") {

        if (requireAdmin()) return true;

        Store.remove(id);
        audit(ctx, "delete", job, claims);
        sendJson(res, 200, { deleted: true, id });
        return true;
    }

    sendJson(res, 405, { error: "method not allowed" });
    return true;
};
