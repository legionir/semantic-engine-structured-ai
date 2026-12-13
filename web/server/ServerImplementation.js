"use strict";

const core = require("../../agent");
const crypto = require("crypto");
const http = require("http");
const path = require("path");

/*
|--------------------------------------------------------------------------
| Web Console
|--------------------------------------------------------------------------
|
| A thin layer over the same runtime the CLI uses. It streams runtime
| events to the browser and turns approval requests into buttons, which
| is exactly the seam setApprovalHandler was designed for.
|
|   runtime events ──► /api/events (SSE) ──► live delegation tree
|   Approve / Deny ──► /api/approvals/:id ──► setApprovalHandler
|--------------------------------------------------------------------------
*/

const {
    CONSOLE_COOKIE,
    isTrustedProxy,
    newConsoleToken,
    requestPasswordSession,
    requestToken,
    sameOrigin,
    cookieWriteWithoutOrigin,
    tokenMatches,
    createRateLimiters
} = require("./Middleware");
const {
    sendJson,
    setConsoleCookie
} = require("./Response");
const { SseHub } = require("./SseHub");
const BasePath = require("./BasePath");

const { ConsoleAuth: consoleAuth, policy: { ApprovalStore }, ProcessOutputBus } = core;

const createCallLog = require("./console/call-log");
const createConversations = require("./console/conversations");
const createProjectQueue = require("./console/project-queue");
const createSessionLog = require("./console/session-log");
const createSnapshot = require("./console/snapshot");
const createLiveEvents = require("./console/live-events");
const createTaskRunner = require("./console/task-runner");
const createDiscussionRunner = require("./console/discussion-runner");
const createOperatorTools = require("./console/operator-tools");
const createInterruptedRuns = require("./console/interrupted-runs");
const createConversationRewind = require("./console/conversation-rewind");
const { wellEncodedPath, serveStatic } = require("./console/static-files");
const createDashboardWatch = require("./console/dashboard-watch");
const createScheduler = require("./console/scheduler");
const createUpdater = require("./console/updater");
const ScheduleRoutes = require("./routes/schedules"), ProviderRoutes = require("./routes/providers"), UpdateRoutes = require("./routes/update");
const { createPreview } = require("./preview/gateway");

const ROUTE_GROUPS = [
    require("./routes/auth-and-state"),
    UpdateRoutes.gate,
    require("./routes/mcp-serve"),
    require("./routes/mcp-completion"),
    require("./routes/mcp-platform"),
    require("./routes/mcp"),
    require("./routes/sessions"),
    require("./routes/interrupted"),
    require("./routes/tasks"),
    require("./routes/console-conversation"),
    require("./routes/agents"),
    require("./routes/projects"),
    require("./routes/discussion"),
    ProviderRoutes,
    require("./routes/control"),
    require("./routes/logs"),
    require("./routes/system"),
    require("./routes/terminal"),
    require("./routes/files"),
    require("./routes/skills"),
    require("./routes/home"),
    require("./routes/preview"),
    require("./routes/agent-quality"),
    ScheduleRoutes,
    UpdateRoutes
];

/* keystrokes and resizes of an open terminal come in bursts */
const TERMINAL_IO = /^\/api\/terminal\/[a-f0-9]{16}\/(input|resize)$/;


function createServer(runtime, options = {}) {

    /* P4-10: a server's questions (elicitation) now have someone to answer them */
    core.McpInteractions.setInteractive(true);

    /*
    | The console is a control plane, not a public static site. A token is
    | generated even when the caller did not configure one, so forgetting
    | AGENT_CONSOLE_TOKEN can never silently disable authentication.
    */
    const configuredToken =
        runtime.settings &&
        typeof runtime.settings.get === "function"
            ? runtime.settings.get("AGENT_CONSOLE_TOKEN")
            : "";

    const consoleToken =
        String(options.token || configuredToken || newConsoleToken());
    const consolePasswordRequired =
        Boolean(runtime.settings && runtime.settings.get("AGENT_CONSOLE_PASSWORD_REQUIRED"));
    const consolePassword =
        String(runtime.settings && runtime.settings.get("AGENT_CONSOLE_PASSWORD") || "");
    /* read per sign-in, so a settings change applies to the next one */
    const passwordSessionTtlMs = () => runtime.settings.get("CONSOLE_PASSWORD_SESSION_TTL_MS");
    const passwordSessionsMax = () => runtime.settings.get("CONSOLE_PASSWORD_SESSIONS_MAX");
    const passwordSessions = new Map();

    if (consolePasswordRequired && consolePassword.length === 0) {
        throw new Error("AGENT_CONSOLE_PASSWORD_REQUIRED is enabled, but AGENT_CONSOLE_PASSWORD is empty.");
    }

    const toolRuntime =
        require(
            path.join(
                path.resolve(__dirname, "..", ".."),
                "agent",
                "tools"
            )
        );

    const { requestRunFlags } = require("./console/run-flags");

    const requestReasoningEffort = body => {
        const value = body && body.reasoning_effort;
        if (value === undefined || value === null || value === "" || value === "inherit") return null;
        if (["low", "medium", "high", "xhigh"].includes(value)) return value;
        throw Object.assign(new Error("reasoning_effort must be inherit, low, medium, high, or xhigh"), { status: 400 });
    };

    const state = {
        status: "idle",
        cycles: 0,
        lastPlanSignature: null,
        stopRequested: false,
        task: null,
        history: [],
        events: [],
        turnCounter: 0,
        currentTurnId: null,
        approvals: new Map(),
        answer: null,
        error: null,
        startedAt: null,
        finishedAt: null,
        discussion: null,
        projectId: null
    };

    /* ApprovalStore owns pending approval lifecycle; state.approvals remains
       the historical Map exposed by the test/launcher state surface. */
    const approvalStore =
        new ApprovalStore({ pending: state.approvals });

    const clients = new Set();
    const sseHub = new SseHub({ clients });
    /*
    | The limiter is a control-plane guard, so the production default (120
    | requests/minute) is kept. Callers that legitimately exceed it in one
    | window — the web suite drives ~125 API calls over a single shared
    | server — can raise it explicitly via options.apiRateLimit.
    */
    const { api: apiRateLimiter, login: loginRateLimiter, terminal: terminalRateLimiter } =
        createRateLimiters(options.apiRateLimit, () => runtime.settings.get("TRUSTED_PROXIES"));

    function limiterFor(req, pathname) {
        return req.method === "POST" && TERMINAL_IO.test(pathname) ? terminalRateLimiter : apiRateLimiter;
    }

    function issuePasswordSession() {
        const now = Date.now();
        for (const [token, expiresAt] of passwordSessions.entries()) {
            if (expiresAt <= now) {
                passwordSessions.delete(token);
            }
        }
        while (passwordSessions.size >= passwordSessionsMax()) {
            const oldest = passwordSessions.keys().next().value;
            if (!oldest) break;
            passwordSessions.delete(oldest);
        }
        const token = newConsoleToken();
        passwordSessions.set(token, now + passwordSessionTtlMs());
        return token;
    }

    function passwordSessionMatches(req, url) {
        const supplied = requestPasswordSession(req, url);
        if (typeof supplied !== "string" || supplied.length === 0) return false;
        const now = Date.now();
        let matched = false;
        for (const [token, expiresAt] of passwordSessions.entries()) {
            if (expiresAt <= now) {
                passwordSessions.delete(token);
                continue;
            }
            if (tokenMatches(supplied, token)) {
                matched = true;
            }
        }
        return matched;
    }

    /* sign-out: forget the session the request carries, so a copied cookie
       or in-memory session stops working too */
    function revokePasswordSession(req, url) {
        const supplied = requestPasswordSession(req, url);
        if (typeof supplied !== "string" || supplied.length === 0) return false;
        let revoked = false;
        for (const token of [...passwordSessions.keys()]) {
            if (tokenMatches(supplied, token)) {
                passwordSessions.delete(token);
                revoked = true;
            }
        }
        return revoked;
    }

    function passwordMatches(candidate) {
        if (typeof candidate !== "string") return false;
        const supplied = Buffer.from(candidate);
        const expected = Buffer.from(consolePassword);
        return supplied.length === expected.length && crypto.timingSafeEqual(supplied, expected);
    }


    /*
    | The closure's state and helpers live in ./console: each factory reads
    | what it needs from `shared` and adds what it returns, so the order
    | below is the dependency order (and keeps the bus listeners in place).
    */
    const shared = { approvalStore, runtime, sseHub, state };

    Object.assign(shared, createCallLog(shared));
    Object.assign(shared, createConversations(shared));
    Object.assign(shared, createProjectQueue(shared));
    Object.assign(shared, createSessionLog(shared));
    Object.assign(shared, createConversationRewind(shared));
    Object.assign(shared, createSnapshot(shared));
    Object.assign(shared, createLiveEvents(shared));
    Object.assign(shared, createTaskRunner(shared));
    Object.assign(shared, createDiscussionRunner(shared));
    Object.assign(shared, createInterruptedRuns(shared));
    Object.assign(shared, createOperatorTools(shared, options.terminal));
    Object.assign(shared, createScheduler(shared));
    Object.assign(shared, createUpdater(shared));

    const {
        DISCUSSION_MODULE,
        activateSession,
        broadcastProcessOutput,
        calls,
        closeOperatorTools,
        discussionService,
        eventForClient,
        projectSlotBusy,
        resolveApproval,
        saveSession,
        sessions,
        slotView,
        snapshot,
        snapshotFor,
        startDiscussion,
        startTask
    } = shared;


    /*
    | What the route groups (routes/*.js) share with this closure. Built once
    | the closure is complete; the groups read it per request.
    */
    const dashboardWatch = createDashboardWatch();

    const trustedProxyRequest = req => isTrustedProxy(
        req,
        runtime.settings && typeof runtime.settings.get === "function"
            ? runtime.settings.get("TRUSTED_PROXIES")
            : ""
    );

    /* apps on local ports, opened by path, subdomain or tunnel (preview/gateway.js) */
    const preview = createPreview({
        settings: runtime.settings,
        consolePort: () => (listeningServer || server).address()?.port,
        trusted: trustedProxyRequest,
        logs: shared.logs
    });

    const ctx = {
        DISCUSSION_MODULE,
        activateSession,
        addMessage: shared.addMessage,
        announcePlan: shared.announcePlan,
        approvalStore,
        calls,
        clearForeground: shared.clearForeground,
        conversationRewind: shared.conversationRewind,
        conversations: shared.conversations,
        conversationsFor: shared.conversationsFor,
        consolePasswordRequired,
        dashboardWatch,
        discussionService,
        scheduler: shared.scheduler,
        updater: shared.updater,
        preview,
        eventForClient,
        interrupted: shared.interrupted,
        loginRateLimiter,
        logHub: shared.logHub,
        logs: shared.logs,
        issuePasswordSession,
        passwordMatches,
        revokePasswordSession,
        projectQueue: shared.projectQueue,
        projectSlotBusy,
        projectSnapshot: shared.projectSnapshot,
        requestReasoningEffort,
        requestRunFlags,
        resolveApproval,
        runtime,
        saveSession,
        sessions,
        slotView,
        snapshot,
        snapshotFor,
        sseHub,
        startDiscussion,
        startTask,
        state,
        processStreams: shared.processStreams,
        projectRoot: shared.projectRoot,
        terminals: shared.terminals,
        toolRuntime,
        verifyConsoleToken: candidate => typeof candidate === "string" && candidate.trim() !== "" && Boolean(consoleAuth.resolve(candidate.trim(), consoleToken)),
        workspaceRoot: shared.workspaceRoot
    };


    /* who a request is: the password session, or the token it carries */
    function claimsFor(req, url) {

        const passwordSessionAuthenticated =
            consolePasswordRequired && passwordSessionMatches(req, url);

        if (consolePasswordRequired) {
            const headerToken =
                typeof req.headers.authorization === "string"
                    ? /^Bearer\s+(.+)$/i.exec(req.headers.authorization)?.[1]
                    : req.headers["x-console-token"];
            return {
                passwordSessionAuthenticated,
                claims: passwordSessionAuthenticated
                    ? consoleAuth.masterClaims()
                    : consoleAuth.resolve(headerToken || null, consoleToken)
            };
        }

        return {
            passwordSessionAuthenticated,
            claims: consoleAuth.resolve(requestToken(req, url), consoleToken)
        };
    }


    const handle =
        async (req, res) => {

            let url;

            /* behind a proxy on a sub-path: /ai/api/state is /api/state (BasePath.js) */
            if (!preview.isPreviewHost(req)) BasePath.strip(req);

            try {

                url = new URL(req.url, `http://${req.headers.host || "localhost"}`);

            } catch {

                /* P0-4: a malformed Host header or request URL is a client error. */
                sendJson(res, 400, { error: "malformed request URL or Host header" });
                return;
            }

            /* <port>.<PREVIEW_DOMAIN> is an app, not the console */
            if (preview.isPreviewHost(req)) {
                await preview.serveHost(req, res).catch(error => {
                    if (!res.headersSent) sendJson(res, 502, { error: error.message });
                });
                return;
            }

            const { pathname } = url;
            const isApiRequest = pathname.startsWith("/api/");

            /* a schedule's webhook (/hooks/) has no token, so it counts here too */
            /* S2-4 / B4: a refused client is told when to come back (Retry-After) */
            if ((isApiRequest || pathname.startsWith("/hooks/")) && !limiterFor(req, pathname).allow(req)) {
                const seconds = Math.max(1, Math.ceil(limiterFor(req, pathname).retryAfterMs(req) / 1000));
                sendJson(res, 429, { error: "console API rate limit exceeded", retry_after_s: seconds }, { "retry-after": String(seconds) });
                return;
            }

            const authStatusRoute = pathname === "/auth/status" && req.method === "GET";
            const authLoginRoute = pathname === "/auth/login" && req.method === "POST";
            const authLogoutRoute = pathname === "/auth/logout" && req.method === "POST";
            const trustedProxy = trustedProxyRequest(req);

            if (
                (isApiRequest || authLoginRoute || authLogoutRoute) &&
                !sameOrigin(
                    req.headers.origin,
                    req.headers.host,
                    trustedProxy ? req.headers["x-forwarded-host"] : null
                )
            ) {
                sendJson(res, 403, { error: "cross-origin console request refused" });
                return;
            }

            if ((isApiRequest || authLoginRoute || authLogoutRoute) && cookieWriteWithoutOrigin(req)) {
                sendJson(res, 403, { error: "a cookie-authenticated write needs an Origin or Sec-Fetch-Site: same-origin header" });
                return;
            }

            const { claims, passwordSessionAuthenticated } = claimsFor(req, url);
            const authenticated = Boolean(claims);

            /*
            | When password login is enabled, browser access uses a distinct,
            | HttpOnly session cookie. Token query parameters and old console
            | cookies cannot silently skip the password screen.
            */
            if (!consolePasswordRequired && authenticated && url.searchParams.has("token")) {
                setConsoleCookie(res, CONSOLE_COOKIE, consoleToken, req, { trustForwarded: trustedProxy });
            }

            /*
            | P4-08: an OAuth provider redirects the browser back here; the
            | one-time state of a sign-in the operator started is the
            | credential, because the console cookie may not travel on a
            | cross-site redirect.
            */
            const oauthCallback = pathname === "/api/mcp/oauth/callback" && req.method === "GET";

            if (
                pathname.startsWith("/api/") &&
                !authenticated &&
                !oauthCallback &&
                pathname !== "/auth/status" &&
                pathname !== "/auth/login"
            ) {
                sendJson(res, 401, { error: "console authentication required" });
                return;
            }

            /*
            | P0-4: scoped tokens. Console-wide changes need the admin
            | (master) token; legacy endpoints that are not tied to a
            | project need a token allowed on every project.
            */
            const refuse = decision => {

                if (decision.ok) {
                    return false;
                }

                sendJson(res, decision.status, { error: decision.error });
                return true;
            };

            const requireAdmin = () =>
                refuse(consoleAuth.authorizeAdmin(claims));

            const requireUnscoped = permission =>
                refuse(consoleAuth.authorizeUnscoped(claims, permission));

            /* what the route groups read about this request */
            const request = {
                authLoginRoute,
                authLogoutRoute,
                authStatusRoute,
                authenticated,
                claims,
                passwordSessionAuthenticated,
                pathname,
                refuse,
                req,
                requireAdmin,
                requireUnscoped,
                res,
                trustedProxy,
                url
            };

            /* /preview/<port>/… is the app on that port, for the signed-in admin */
            if (preview.PATH_PREFIX.test(pathname)) {
                await preview.servePath(req, res, { admin: consoleAuth.authorizeAdmin(claims).ok });
                return;
            }

            try {

                /* the API routes, group by group, in a fixed order */
                for (const routes of ROUTE_GROUPS) {
                    if (await routes(ctx, request)) {
                        return;
                    }
                }

                /* ---------------------------------------------- static */

                const isStaticRead = req.method === "GET" || req.method === "HEAD";

                /* P0-4: static and deep-link paths are not decoded by the
                   router, so a malformed escape must still be a 400. */
                if (isStaticRead && !wellEncodedPath(pathname)) {

                    sendJson(res, 400, { error: "malformed percent-encoding in request path" });
                    return;
                }

                if (
                    isStaticRead &&
                    (pathname === "/projects" || pathname.startsWith("/projects/"))
                ) {

                    /* Phase 11: the console owns /projects/:id so a
                       dashboard deep-link loads the same page. */
                    await serveStatic(req, res, "/");
                    return;
                }

                /* the home page opens first; the console lives at /console
                   (an old /?project= link still opens the console) */
                if (isStaticRead && (pathname === "/console" || pathname === "/console/")) {

                    await serveStatic(req, res, "/");
                    return;
                }

                if (isStaticRead && pathname === "/" && !url.searchParams.has("project")) {

                    await serveStatic(req, res, "/home.html");
                    return;
                }

                if (isStaticRead) {

                    await serveStatic(req, res, pathname);

                    return;
                }

                sendJson(res, 405, { error: "method not allowed" });

            } catch (error) {

                const status = error instanceof URIError ? 400 : error.status || 500;

                if (status >= 500) {
                    shared.logs.error("server", `${req.method} ${pathname} failed: ${error.message}`, {
                        status,
                        stack: String(error.stack || "").slice(0, 4000)
                    });
                }

                sendJson(
                    res,
                    status,
                    {
                        error: error instanceof URIError
                            ? "malformed percent-encoding in request path"
                            : error.message
                    }
                );
            }
        };

    const server =
        http.createServer(handle);

    /* the server that actually listens (WebServer puts its own in front) */
    let listeningServer = null;

    /* WebSocket upgrades exist only for previews (a dev server's hot reload) */
    function upgrade(req, socket, head) {

        socket.on("error", () => socket.destroy());
        if (!preview.isPreviewHost(req)) BasePath.strip(req);
        let url;

        try {
            url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
        } catch {
            socket.destroy();
            return;
        }

        if (preview.isPreviewHost(req)) {
            preview.upgradeHost(req, socket, head);
            return;
        }

        if (preview.PATH_PREFIX.test(url.pathname)) {
            preview.upgradePath(req, socket, head, { admin: consoleAuth.authorizeAdmin(claimsFor(req, url).claims).ok });
            return;
        }

        socket.destroy();
    }

    server.on("upgrade", upgrade);


    return {
        server,
        handle,

        /* the listening server in front of this one: its port is the console's, its upgrades are previews */
        attach(front) {
            listeningServer = front;
            front.on("upgrade", upgrade);
        },

        /* a request for <port>.<PREVIEW_DOMAIN>, which no console route may answer */
        isPreviewHost: req => preview.isPreviewHost(req),

        state,
        startTask,
        snapshot,
        eventForClient,
        approvalStore,
        resolveApproval,
        sseHub,

        /* Exposed to the launcher/test harness, never sent by an API route. */
        token: consoleToken,
        updater: shared.updater,

        listen(port, host) {

            return new Promise(resolve => server.listen(port, host, () => resolve(server.address())));
        },

        close() {

            ProcessOutputBus.removeListener(ProcessOutputBus.outputEvent, broadcastProcessOutput);

            closeOperatorTools();

            /* Do not leave MCP children/background processes behind. */
            toolRuntime.shutdown();

            sseHub.close();
            dashboardWatch.close();
            shared.scheduler.stop();
            shared.updater.stop();
            preview.close();

            return server.listening ? new Promise(resolve => server.close(resolve)) : Promise.resolve();
        }
    };
}


module.exports = {
    createServer
};
