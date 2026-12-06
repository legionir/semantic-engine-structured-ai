"use strict";

/*
|--------------------------------------------------------------------------
| Control, settings and health routes
|--------------------------------------------------------------------------
|
| Approvals, cancel, clear, approval mode, the model catalog, settings,
| stats, metrics and health.
|
| Called in order by the console's request handler (ServerImplementation).
| It returns true once it has answered the request, false when the request
| is not one of its routes, so the next group gets it.
*/

const core = require("../../../agent");
const consoleAuth = core.ConsoleAuth;
const { readBody } = require("../RequestBody");
const { sendJson } = require("../Response");
const { validateAgentOverrides } = require("../console/agent-records");
const { listModelsDetailed, listModelCatalog, clearModelCatalogCache } = core.ModelCatalog;
const ProviderCatalog = core.ProviderCatalog;


/* the id of the project a run without an explicit project runs in */
function defaultProjectIdOf(runtime) {

    try {
        const context = typeof runtime.resolveRunProjectContext === "function"
            ? runtime.resolveRunProjectContext({})
            : null;
        return (context && (context.projectId || (context.project && context.project.id))) || null;
    } catch {
        return null;
    }
}


/* is this tracked run the one the console's Stop button means? */
function isForegroundRun(run, state, defaultProjectId, conversations) {

    if (state.currentTurnId && run.turnId === state.currentTurnId) {
        return true;
    }

    const projectId = run.projectId || null;

    if (projectId === (state.projectId || null)) {
        return true;
    }

    if (!state.projectId && defaultProjectId && projectId === defaultProjectId) {

        /* a background conversation of that same project keeps running */
        const conv = conversations && typeof conversations.get === "function"
            ? conversations.get(projectId)
            : null;

        return !(conv && conv.background && run.turnId && conv.currentTurnId === run.turnId);
    }

    return false;
}


module.exports = async function ControlRoutes(shared, request) {

    const {
        approvalStore,
        clearForeground,
        resolveApproval,
        runtime,
        state,
        toolRuntime
    } = shared;

    const {
        claims,
        pathname,
        refuse,
        req,
        requireAdmin,
        requireUnscoped,
        res,
        url
    } = request;

    /* ------------------------------------------ approvals */

    if (
        pathname.startsWith("/api/approvals/") &&
        req.method === "POST"
    ) {

        const id =
            decodeURIComponent(
                pathname.slice("/api/approvals/".length)
            );

        /*
        | P0-4: only a token allowed on the approval's project
        | may answer it; approvals of the legacy console run
        | (no project) need a token for every project.
        */
        const pendingApproval =
            approvalStore.getPending(id);

        if (pendingApproval) {

            const ownerProject =
                pendingApproval.project_id ||
                pendingApproval.projectId ||
                null;

            const decision =
                ownerProject
                    ? consoleAuth.authorize(claims, {
                        projectId: ownerProject,
                        permission: "project:write"
                    })
                    : consoleAuth.authorizeUnscoped(claims, "project:write");

            if (refuse(decision)) {
                return true;
            }

        } else if (
            refuse(consoleAuth.authorize(claims, { permission: "project:write" }))
        ) {
            return true;
        }

        const body =
            await readBody(req);

        const resolved =
            resolveApproval(
                id,
                body.approved === true
            );

        sendJson(
            res,
            resolved
                ? 200
                : 404,
            {
                resolved
            }
        );

        return true;
    }

    /* --------------------------------------------- control */

    if (
        pathname === "/api/cancel" &&
        req.method === "POST"
    ) {

        if (requireUnscoped("project:write")) {
            return true;
        }

        state.stopRequested = true;

        const runManager = runtime.runManager;
        const activeRuns = runManager && typeof runManager.activeRuns === "function"
            ? runManager.activeRuns()
            : [];
        const queuedRuns = runManager && typeof runManager.queuedRuns === "function"
            ? runManager.queuedRuns()
            : [];
        let cancelledTrackedRun = false;

        /*
        | The foreground run is found by its turn id first. A console with no
        | project selected (state.projectId null) runs in the workspace's
        | default project, whose run carries that project's id — matching on
        | the raw null missed it, the global legacy RUN (no controller) was
        | "cancelled" instead, and Stop answered 200 while the run went on.
        */
        const defaultProjectId = state.projectId ? null : defaultProjectIdOf(runtime);

        for (const run of [...activeRuns, ...queuedRuns]) {
            if (isForegroundRun(run, state, defaultProjectId, shared.conversations)) {
                cancelledTrackedRun = runtime.cancelRunById(run.runId, "web console") || cancelledTrackedRun;
            }
        }

        if (!cancelledTrackedRun) {
            runtime.cancelRun("web console");
        }

        /* only the foreground's questions: a background project's run
           keeps its own pending approval (P1-03) */
        for (const id of approvalStore.pendingKeys()) {

            const pending = approvalStore.getPending(id);

            if (
                !pending ||
                pending.ownerTurnId === state.currentTurnId ||
                (pending.project_id || null) === (state.projectId || null)
            ) {
                resolveApproval(id, false);
            }
        }

        sendJson(res, 200, { cancelled: true });

        return true;
    }

    if (
        pathname === "/api/clear" &&
        req.method === "POST"
    ) {

        if (requireUnscoped("project:write")) {
            return true;
        }

        if (!clearForeground()) {

            sendJson(res, 409, {
                error: "cannot clear while a task is running"
            });

            return true;
        }

        sendJson(res, 200, { cleared: true });

        return true;
    }

    if (
        pathname === "/api/approval-mode" &&
        req.method === "POST"
    ) {

        if (requireAdmin()) {
            return true;
        }

        const body =
            await readBody(req);

        try {

            runtime.setApprovalMode(body.mode);

        } catch (error) {

            sendJson(res, 400, {
                error: error.message
            });

            return true;
        }

        runtime.events.emit("session:approval_mode", {
            mode: body.mode
        });

        sendJson(res, 200, { mode: body.mode });

        return true;
    }

    /* ------------------------------------------ model catalog */

    /* what each role runs on right now (model, model_source, provider or
       the resolution error) — no upstream call, so the Options sheet and
       the LLM modal show it even while a provider is down */
    if (
        pathname === "/api/models/effective" &&
        req.method === "GET"
    ) {
        if (requireAdmin()) return true;
        sendJson(res, 200, {
            roles: typeof runtime.endpointOverview === "function" ? runtime.endpointOverview({ detail: true }) : []
        });
        return true;
    }

    if (
        pathname === "/api/models" &&
        req.method === "GET"
    ) {
        if (requireAdmin()) return true;
        /* ?refresh=1 skips the server's catalog cache (the picker's Refresh) */
        const refresh = ["1", "true"].includes(String(url.searchParams.get("refresh") || "").toLowerCase());
        const roles = () => typeof runtime.endpointOverview === "function"
            ? runtime.endpointOverview({ detail: true })
            : [];
        try {
            const providerId = url.searchParams.get("provider");
            const role = url.searchParams.get("role");

            if (providerId) {
                /* item 27: one PROVIDERS entry's model list; unknown is 404 */
                const listing = await listModelsDetailed({ provider: providerId, refresh });
                sendJson(res, 200, { models: listing.models, provider: providerId, fetched_at: listing.fetchedAt });
            } else if (role) {
                const listing = await listModelsDetailed({ role, refresh });
                sendJson(res, 200, { models: listing.models, fetched_at: listing.fetchedAt });
            } else {
                const catalog = await listModelCatalog({ refresh });
                /* what each role would actually run on right now, so the
                   LLM modal can show the effective models, not just lists */
                sendJson(res, 200, { ...catalog, roles: roles() });
            }
        } catch (error) {
            sendJson(res, error.status || 502, {
                error: error.message,
                ...(error.errors ? { errors: error.errors } : {}),
                roles: roles()
            });
        }
        return true;
    }

    /* --------------------------------------------- settings */

    if (
        pathname === "/api/settings" &&
        req.method === "GET"
    ) {

        if (requireAdmin()) {
            return true;
        }

        sendJson(res, 200, {
            settings:
                runtime.settings.all()
        });

        return true;
    }

    if (
        pathname === "/api/settings" &&
        req.method === "POST"
    ) {

        if (requireAdmin()) {
            return true;
        }

        const body =
            await readBody(req);

        try {

            /* items 14/15: a raw key or a broken list never reaches the settings */
            if (body.reset !== true && body.key === "PROVIDERS") {
                ProviderCatalog.parse(body.value);
            }

            /* item 38: a broken override map never reaches the settings */
            if (body.reset !== true && body.key === "AGENT_OVERRIDES") {
                validateAgentOverrides(body.value);
            }

            if (body.reset !== true) {
                const layer = /^ENDPOINT_(MAIN|L1|L2|L3|SUMMARY)_FALLBACKS$/.exec(String(body.key));
                if (layer) {
                    ProviderCatalog.parseRoleFallbacks(layer[1], body.value);
                }
            }

            const value =
                body.reset === true
                    ? runtime.settings.reset(body.key)
                    : runtime.settings.set(body.key, body.value);

            const definition =
                runtime.settings.describe(
                    runtime.settings.definitionOf(body.key)
                );

            if (
                /^(AGENT_PROVIDER|AGENT_PROVIDER_REGION|AGENT_BASE_URL|AGENT_API_KEY|AGENT_PROXY_URL|AZURE_OPENAI_API_VERSION|BEDROCK_ACCESS_KEY_ID|BEDROCK_SECRET_ACCESS_KEY|BEDROCK_SESSION_TOKEN|PROVIDERS|ENDPOINT_(MAIN|L1|L2|L3|SUMMARY)_(BASE_URL|API_KEY|MODEL))$/.test(String(body.key))
            ) {
                clearModelCatalogCache();
            }

            runtime.events.emit("settings:changed", {
                key: body.key,
                value: definition.value,
                source: definition.source
            });

            sendJson(res, 200, {
                setting: definition,

                applied_to_running_agent:
                    state.status === "running"
            });

            void value;

        } catch (error) {

            sendJson(res, 400, {
                error: error.message
            });
        }

        return true;
    }

    if (
        pathname === "/api/stats" &&
        req.method === "GET"
    ) {

        if (requireAdmin()) {
            return true;
        }

        sendJson(
            res,
            200,
            await toolRuntime.telemetry.runtime_stats({
                recent_limit: 10
            })
        );

        return true;
    }

    /* the default workspace's token usage (a project's: /api/projects/<id>/usage) */
    if (
        pathname === "/api/usage" &&
        req.method === "GET"
    ) {

        if (!consoleAuth.allowsAllProjects(claims)) {
            sendJson(res, 403, { error: "this token reads the usage of its own projects only" });
            return true;
        }

        sendJson(res, 200, {
            project_id: null,
            retention_days: runtime.settings.get("USAGE_RETENTION_DAYS"),
            ...runtime.usage.read(runtime.usage.queryOptions(url && url.searchParams))
        });
        return true;
    }

    if (
        pathname === "/api/metrics" &&
        req.method === "GET"
    ) {

        const snap = runtime.observability.snapshot();

        if (!consoleAuth.allowsAllProjects(claims)) {

            const allowed = {};

            for (const [id, metrics] of Object.entries(snap.projects)) {

                if (consoleAuth.allowsProject(claims, id)) {
                    allowed[id] = metrics;
                }
            }

            sendJson(res, 200, { projects: allowed });
            return true;
        }

        sendJson(res, 200, snap);
        return true;
    }

    if (
        pathname === "/api/health" &&
        req.method === "GET"
    ) {

        const health = runtime.observability.health();

        if (!consoleAuth.allowsAllProjects(claims)) {

            const allowed = {};
            let ok = 0;
            let degraded = 0;
            let down = 0;

            for (const [id, item] of Object.entries(health.projects)) {

                if (consoleAuth.allowsProject(claims, id)) {
                    allowed[id] = item;
                    if (item.status === "down") down++;
                    else if (item.status === "degraded") degraded++;
                    else ok++;
                }
            }

            sendJson(res, 200, {
                status: down + degraded === 0 ? "ok" : "degraded",
                counts: { ok, degraded, down },
                projects: allowed
            });
            return true;
        }

        sendJson(res, 200, health);
        return true;
    }

    return false;
};
