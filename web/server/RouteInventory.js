"use strict";

/*
| Complete method × path inventory for the Web Console API — Phase 23.
| Dynamic parameters are written with `:name`; the paths are the public
| contract, not implementation details of a controller.
*/

const ROUTES = Object.freeze([
    ["GET", "/auth/status"],
    ["POST", "/auth/login"],
    ["POST", "/auth/logout"],
    ["GET", "/api/events"],
    ["GET", "/api/state"],
    ["GET", "/api/agent-os/v1/cards"],
    ["GET", "/api/agent-os/v1/package-history"],
    ["GET", "/api/agent-os/v1/system"],
    ["GET", "/api/agent-os/v1/validation-status"],
    ["GET", "/api/agent-os/v1/notes"],
    ["PUT", "/api/agent-os/v1/notes"],
    ["GET", "/api/mcp"],
    ["POST", "/api/mcp"],
    ["DELETE", "/api/mcp/:name"],
    ["POST", "/api/mcp/:name/enabled"],
    ["POST", "/api/mcp/:name/reconnect"],
    ["GET", "/api/mcp/catalog"],
    ["POST", "/api/mcp/catalog/:id/activate"],
    ["POST", "/api/mcp/catalog/:name/deactivate"],
    ["GET", "/api/mcp/prerequisites"],
    ["GET", "/api/mcp/prerequisites/:id/install"],
    ["POST", "/api/mcp/prerequisites/:id/install"],
    ["GET", "/api/secrets"],
    ["PUT", "/api/secrets/:name"],
    ["DELETE", "/api/secrets/:name"],
    ["GET", "/api/sessions"],
    ["POST", "/api/sessions"],
    ["GET", "/api/sessions/:id"],
    ["POST", "/api/sessions/:id"],
    ["DELETE", "/api/sessions/:id"],
    ["GET", "/api/calls"],
    ["GET", "/api/calls/:key"],
    ["GET", "/api/models"],
    ["POST", "/api/tasks"],
    ["GET", "/api/queue"],
    ["DELETE", "/api/queue"],
    ["PATCH", "/api/queue/:itemId"],
    ["DELETE", "/api/queue/:itemId"],
    ["POST", "/api/queue/resume"],
    ["POST", "/api/rewind"],
    ["GET", "/api/projects"],
    ["POST", "/api/projects"],
    ["GET", "/api/projects/:projectId"],
    ["PATCH", "/api/projects/:projectId"],
    ["DELETE", "/api/projects/:projectId"],
    ["GET", "/api/projects/:projectId/state"],
    ["GET", "/api/projects/:projectId/desktop-summary"],
    ["GET", "/api/projects/:projectId/sessions"],
    ["GET", "/api/projects/:projectId/memory-summary"],
    ["GET", "/api/projects/:projectId/events"],
    ["POST", "/api/projects/:projectId/cancel"],
    ["POST", "/api/projects/:projectId/chat"],
    ["POST", "/api/projects/:projectId/tasks"],
    ["GET", "/api/projects/:projectId/jobs/:jobId"],
    ["GET", "/api/projects/:projectId/jobs"],
    ["GET", "/api/projects/:projectId/metrics"],
    ["GET", "/api/projects/:projectId/usage"],
    ["GET", "/api/projects/:projectId/health"],
    ["GET", "/api/conversations"],
    ["GET", "/api/projects/:projectId/queue"],
    ["POST", "/api/projects/:projectId/queue"],
    ["DELETE", "/api/projects/:projectId/queue"],
    ["PATCH", "/api/projects/:projectId/queue/:itemId"],
    ["DELETE", "/api/projects/:projectId/queue/:itemId"],
    ["POST", "/api/projects/:projectId/queue/resume"],
    ["POST", "/api/projects/:projectId/correction"],
    ["POST", "/api/projects/:projectId/rewind"],
    ["POST", "/api/projects/:projectId/clear"],
    ["GET", "/api/projects/:projectId/discussions"],
    ["POST", "/api/projects/:projectId/discussions"],
    ["GET", "/api/projects/:projectId/discussions/:discussionId"],
    ["GET", "/api/discussion/personas"],
    ["POST", "/api/discussion"],
    ["POST", "/api/approvals/:id"],
    ["POST", "/api/cancel"],
    ["POST", "/api/clear"],
    ["POST", "/api/approval-mode"],
    ["GET", "/api/settings"],
    ["POST", "/api/settings"],
    ["GET", "/api/settings/providers/:id"],
    ["PATCH", "/api/settings/providers/:id"],
    ["DELETE", "/api/settings/providers/:id"],
    ["POST", "/api/settings/providers/:id/enabled"],
    ["GET", "/api/stats"],
    ["GET", "/api/metrics"],
    ["GET", "/api/usage"],
    ["GET", "/api/health"],
    ["GET", "/api/logs"],
    ["POST", "/api/logs"],
    ["DELETE", "/api/logs"],
    ["GET", "/api/interrupted"],
    ["POST", "/api/interrupted/:id/resume"],
    ["DELETE", "/api/interrupted/:id"],
    ["GET", "/api/project-clones"],
    ["POST", "/api/project-clones"],
    ["GET", "/api/project-clones/:id"],
    ["GET", "/api/system"],
    ["POST", "/api/system/processes/:id/stop"],
    ["GET", "/api/system/processes"],
    ["GET", "/api/system/processes/:id/stream"],
    ["POST", "/api/system/processes/:id/input"],
    ["POST", "/api/system/processes/:id/signal"],
    ["GET", "/api/dashboard"],
    ["GET", "/api/dashboard/stream"],
    ["GET", "/api/dashboard/widgets/:id/data"],
    ["PUT", "/api/dashboard/widgets/:id"],
    ["DELETE", "/api/dashboard/widgets/:id"],
    ["GET", "/api/chats"],
    ["POST", "/api/chats"],
    ["GET", "/api/chats/:id"],
    ["DELETE", "/api/chats/:id"],
    ["POST", "/api/chats/:id/messages"],
    ["POST", "/api/chats/:id/stop"],
    ["GET", "/api/preview"],
    ["POST", "/api/preview/links"],
    ["POST", "/api/preview/tunnels"],
    ["DELETE", "/api/preview/tunnels/:id"],
    ["POST", "/api/preview/request"],
    ["GET", "/api/logs/stream"],
    ["GET", "/api/logs/download"],
    ["GET", "/api/terminal"],
    ["POST", "/api/terminal"],
    ["GET", "/api/terminal/:id/stream"],
    ["POST", "/api/terminal/:id/input"],
    ["POST", "/api/terminal/:id/resize"],
    ["DELETE", "/api/terminal/:id"],
    ["GET", "/api/files"],
    ["POST", "/api/files"],
    ["DELETE", "/api/files"],
    ["GET", "/api/files/content"],
    ["PUT", "/api/files/content"],
    ["POST", "/api/files/rename"],
    ["POST", "/api/files/copy"],
    ["POST", "/api/files/extract"],
    ["GET", "/api/files/download"],
    ["PUT", "/api/files/upload"],
    ["GET", "/api/skills"],
    ["PUT", "/api/skills/prompt"],
    ["POST", "/api/skills/prompt/reset"],
    ["GET", "/api/agents"],
    ["GET", "/api/agents/:name"],
    ["PUT", "/api/agents/:name"],
    ["DELETE", "/api/agents/:name"],
    ["GET", "/api/projects/:projectId/agents"],
    ["POST", "/api/projects/:projectId/agents"],
    ["PUT", "/api/projects/:projectId/agents/:name"],
    ["DELETE", "/api/projects/:projectId/agents/:name"],
    ["GET", "/api/snapshots"],
    ["POST", "/api/snapshots/git-init"],
    ["GET", "/api/snapshots/:runId"],
    ["POST", "/api/snapshots/:runId/revert"],
    ["POST", "/api/snapshots/:runId/decision"],
    ["POST", "/api/review"],
    ["POST", "/api/runs/extend-budget"],
    ["GET", "/api/schedules"],
    ["POST", "/api/schedules"],
    ["PATCH", "/api/schedules/:id"],
    ["DELETE", "/api/schedules/:id"],
    ["POST", "/api/schedules/:id/run"],
    ["POST", "/api/schedules/:id/webhook"],
    ["POST", "/hooks/schedules/:id"],
    ["GET", "/api/update"],
    ["POST", "/api/update/check"],
    ["POST", "/api/update/apply"],
    ["POST", "/api/update/rollback"],
    ["POST", "/api/update/restart"],
    ["POST", "/api/update/cancel"],
    ["GET", "/"],
    ["GET", "/projects"],
    ["GET", "/projects/:projectId"]
].map(([method, path]) => Object.freeze({ method, path })));


function key(route) {
    return `${route.method} ${route.path}`;
}


function keys() {
    return ROUTES.map(key);
}


function assertUnique() {

    const values = keys();
    const unique = new Set(values);

    if (unique.size !== values.length) {
        throw new Error("Web route inventory contains duplicate entries.");
    }

    return true;
}


assertUnique();


module.exports = {
    ROUTES,
    key,
    keys,
    assertUnique
};
