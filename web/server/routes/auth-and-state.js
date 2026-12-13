"use strict";

/*
|--------------------------------------------------------------------------
| Auth, event stream and state
|--------------------------------------------------------------------------
|
| Login, logout and the auth status, the SSE event stream (with its snapshot)
| and the console state.
|
| Called in order by the console's request handler (ServerImplementation).
| It returns true once it has answered the request, false when the request
| is not one of its routes, so the next group gets it.
*/

const core = require("../../../agent");
const consoleAuth = core.ConsoleAuth;
const { CONSOLE_COOKIE } = require("../Middleware");
const { clearConsoleCookies, sendJson, setConsoleCookie } = require("../Response");
const { parseSince, resumeSnapshot } = require("../console/event-retention");
const { readBody } = require("../RequestBody");


module.exports = async function AuthAndStateRoutes(shared, request) {

    const {
        consolePasswordRequired,
        eventForClient,
        issuePasswordSession,
        loginRateLimiter,
        passwordMatches,
        projectSnapshot,
        revokeBrowserSession,
        issueTokenSession,
        snapshot,
        snapshotFor,
        sseHub
    } = shared;

    const {
        authLoginRoute,
        authLogoutRoute,
        authStatusRoute,
        authenticated,
        claims,
        passwordSessionAuthenticated,
        pathname,
        req,
        res,
        trustedProxy,
        url
    } = request;

    if (authStatusRoute) {
        sendJson(res, 200, {
            passwordRequired: consolePasswordRequired,
            authenticated: consolePasswordRequired
                ? passwordSessionAuthenticated
                : Boolean(authenticated)
        });
        return true;
    }

    if (authLoginRoute) {
        if (!loginRateLimiter.allow(req)) {
            sendJson(res, 429, { error: "too many login attempts; try again later" });
            return true;
        }
        const body = await readBody(req, { maxBytes: 4096 });

        if (!consolePasswordRequired) {
            if (body.password !== undefined && body.token === undefined) {
                sendJson(res, 404, { error: "password login is disabled" });
                return true;
            }
            const candidate = typeof body.token === "string" ? body.token.trim() : "";
            const sessionToken = issueTokenSession(candidate);
            if (!sessionToken) {
                sendJson(res, 401, { error: "invalid console token" });
                return true;
            }
            setConsoleCookie(res, CONSOLE_COOKIE, sessionToken, req, { trustForwarded: trustedProxy });
            res.setHeader("cache-control", "no-store");
            sendJson(res, 200, { ok: true, sessionToken });
            return true;
        }

        if (!passwordMatches(body.password)) {
            sendJson(res, 401, { error: "incorrect password" });
            return true;
        }
        const sessionToken = issuePasswordSession();
        setConsoleCookie(res, "structured_ai_console_password", sessionToken, req, { trustForwarded: trustedProxy });
        res.setHeader("cache-control", "no-store");
        sendJson(res, 200, { ok: true, sessionToken });
        return true;
    }

    /*
    | Sign out: revoke the session this browser carries and expire
    | both console cookies. It needs no valid credential (an expired session
    | can still sign out), is same-origin only, and is safe to repeat. A
    | console token itself stays valid: it is configuration, not a session.
    */
    if (authLogoutRoute) {
        const revoked = revokeBrowserSession(req, url);
        clearConsoleCookies(res, [CONSOLE_COOKIE, "structured_ai_console_password"], req, { trustForwarded: trustedProxy });
        res.setHeader("cache-control", "no-store");
        sendJson(res, 200, { ok: true, revoked });
        return true;
    }

    /* ---------------------------------------------- events */

    if (
        pathname === "/api/events" &&
        req.method === "GET"
    ) {

        const filterProjectId =
            url.searchParams.get("projectId");

        if (filterProjectId) {

            const allowed =
                consoleAuth.authorize(claims, {
                    projectId: filterProjectId,
                    permission: "project:read"
                });

            if (!allowed.ok) {

                sendJson(res, allowed.status, { error: allowed.error });
                return true;
            }
        }

        const client = {
            res,
            projectId: filterProjectId || null,
            claims
        };

        /* a project's stream starts from that project's conversation */
        const snap =
            filterProjectId
                ? projectSnapshot(filterProjectId, claims)
                : {
                    ...snapshotFor(claims),
                    events:
                        snapshot().events
                            .map(event => eventForClient(event, client))
                            .filter(Boolean)
                };

        /* plan U5: a reconnecting browser gets only what it has not drawn */
        const resume = parseSince(req.headers["last-event-id"] || url.searchParams.get("since"));

        sseHub.attach(
            req,
            res,
            client,
            {
                type: "snapshot",
                snapshot: resumeSnapshot(snap, resume)
            }
        );

        return true;
    }

    /* ---------------------------------------------- state */

    if (
        pathname === "/api/state" &&
        req.method === "GET"
    ) {

        /* one project's view, like the start of its stream: a project's turns
           run in their own conversation, not in the default one */
        const stateProjectId =
            url.searchParams.get("projectId") || url.searchParams.get("project");

        if (stateProjectId) {

            const allowed =
                consoleAuth.authorize(claims, {
                    projectId: stateProjectId,
                    permission: "project:read"
                });

            if (!allowed.ok) {
                sendJson(res, allowed.status, { error: allowed.error });
                return true;
            }

            sendJson(res, 200, projectSnapshot(stateProjectId, claims));
            return true;
        }

        sendJson(res, 200, snapshotFor(claims));

        return true;
    }

    return false;
};
