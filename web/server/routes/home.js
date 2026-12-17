"use strict";

/*
|--------------------------------------------------------------------------
| Home page routes: widgets and the direct chat
|--------------------------------------------------------------------------
|
|   GET    /api/dashboard                     widgets by section, broken files
|   GET    /api/dashboard/stream              SSE: "dashboard:changed"
|   GET    /api/dashboard/widgets/:id/data    the values a widget shows
|   PUT    /api/dashboard/widgets/:id         save a widget (admin)
|   DELETE /api/dashboard/widgets/:id         delete a widget (admin)
|   GET    /api/chats                         direct chats, newest first
|   POST   /api/chats                         start one
|   GET    /api/chats/models                  model groups for the chat's picker
|   GET    /api/chats/:id                     one chat
|   PUT    /api/chats/:id/pin                 {pinned} — the sheet's PINNED group
|   PUT    /api/chats/:id/title               {title} — rename from the sheet (F1-5)
|   DELETE /api/chats/:id                     delete it
|   POST   /api/chats/:id/messages            {content, attachments, model} → answer
|   POST   /api/chats/:id/stop                stop waiting for the answer (HC-4)
|
| Widgets are read by any signed-in token and changed only with the admin
| token (a widget makes the server fetch a URL). The direct chat spends
| the model's quota outside any project, so it needs a token that may
| write to every project.
*/

const core = require("../../../agent");
const consoleAuth = core.ConsoleAuth;
const WidgetStore = core.WidgetStore;
const WidgetSource = core.WidgetSource;
const DirectChat = core.DirectChat;
const { readBody } = require("../RequestBody");
const { sendJson } = require("../Response");

const WIDGET_PATH = /^\/api\/dashboard\/widgets\/([^/]+)(\/data)?$/;
const CHAT_PATH = /^\/api\/chats\/([^/]+)(\/pin|\/title|\/messages|\/stop)?$/;


async function jsonBody(req, maxBytes) {

    try {
        const body = await readBody(req, { maxBytes });
        return body && typeof body === "object" && !Array.isArray(body) ? body : {};
    } catch (error) {
        throw Object.assign(new Error(error.message), { status: /too large/.test(error.message) ? 413 : 400 });
    }
}


async function dashboardRoutes(ctx, request) {

    const { claims, pathname, refuse, req, requireAdmin, res, url } = request;
    const settings = ctx.runtime.settings;
    const desktopAdapter = url.searchParams.get("view") === "desktop-widgets";
    const adapterDisabled = () => desktopAdapter && settings.get("AGENT_OS_LEGACY_WIDGET_ADAPTER") === "0";

    if (pathname === "/api/dashboard" && req.method === "GET") {

        if (refuse(consoleAuth.authorize(claims, { permission: "project:read" }))) return true;

        if (adapterDisabled()) {
            sendJson(res, 200, { enabled: false, sections: [], unavailableCount: 0 });
            return true;
        }
        const { dir, widgets, errors } = await WidgetStore.list();
        if (desktopAdapter) {
            // The Desktop needs to know a source exists, not its URL or
            // refresh policy. Value loads still use the original policy.
            const visible = widgets.map(({ id, title, section, display, text, link, fields, source }) => ({
                id, title, section, display, text, link, fields: fields.map(({ path: _path, ...format }) => format), source: Boolean(source)
            }));
            sendJson(res, 200, { enabled: true, sections: WidgetStore.sections(visible), unavailableCount: errors.length });
            return true;
        }

        sendJson(res, 200, {
            dir,
            sections: WidgetStore.sections(widgets),
            errors,
            can_edit: consoleAuth.authorizeAdmin(claims).ok
        });
        return true;
    }

    if (pathname === "/api/dashboard/stream" && req.method === "GET") {

        if (refuse(consoleAuth.authorize(claims, { permission: "project:read" }))) return true;

        ctx.dashboardWatch.attach(req, res);
        return true;
    }

    const widgetMatch = WIDGET_PATH.exec(pathname);

    if (!widgetMatch) return false;

    const id = decodeURIComponent(widgetMatch[1]);

    if (widgetMatch[2] && req.method === "GET") {

        if (refuse(consoleAuth.authorize(claims, { permission: "project:read" }))) return true;

        if (adapterDisabled()) {
            sendJson(res, 404, { error: "The Desktop widget adapter is disabled." });
            return true;
        }
        const widget = await WidgetStore.get(id);

        if (!widget) {
            sendJson(res, 404, { error: "unknown widget" });
            return true;
        }

        sendJson(res, 200, await WidgetSource.load(widget, {
            force: url.searchParams.get("force") === "1",
            allowPrivate: settings.get("DASHBOARD_PRIVATE_SOURCES") === true
        }));
        return true;
    }

    if (widgetMatch[2]) return false;

    if (req.method === "PUT") {

        if (requireAdmin()) return true;

        const widget = await WidgetStore.save(await jsonBody(req, 64 * 1024), { id });

        sendJson(res, 200, { widget });
        return true;
    }

    if (req.method === "DELETE") {

        if (requireAdmin()) return true;

        const removed = await WidgetStore.remove(id);

        sendJson(res, removed ? 200 : 404, removed ? { ok: true } : { error: "unknown widget" });
        return true;
    }

    return false;
}


/* The chat's model picker options: the primary catalog plus every
   PROVIDERS entry's own list, each fetched from its provider. A dead
   endpoint fails only its own group — the rest of the picker stays. */
async function chatModelGroups(settings, { refresh = false } = {}) {

    const { listModelsDetailed } = core.ModelCatalog;
    const { parse } = core.ProviderCatalog;
    const groups = [];
    const errors = {};

    const push = async (name, prefix, load) => {
        try {
            const listing = await load();
            groups.push({
                name,
                prefix,
                models: listing.models,
                fetched_at: listing.fetchedAt
            });
        } catch (error) {
            /* the group carries its own failure so the picker can say it
               (and what kind it was) next to that provider */
            errors[name] = String(error.message || error);
            groups.push({ name, prefix, models: [], error: errors[name], error_kind: core.CatalogErrorKind.catalogErrorKind(error) });
        }
    };

    let entries = [];
    try {
        entries = parse(settings.get("PROVIDERS"));
    } catch (error) {
        errors.providers = String(error.message || error);
    }

    /* a disabled provider (enabled: false) is left out of the picker */
    for (const entry of (Array.isArray(entries) ? entries : []).filter(core.ProviderCatalog.isEnabled)) {
        await push(entry.id, entry.id, () => listModelsDetailed({
            provider: entry.id,
            refresh
        }));
    }

    return { groups, errors };
}


async function chatRoutes(ctx, request) {

    const { claims, pathname, refuse, req, res } = request;

    if (pathname !== "/api/chats" && !pathname.startsWith("/api/chats/")) return false;

    if (refuse(consoleAuth.authorizeUnscoped(claims, "project:write"))) return true;

    if (pathname === "/api/chats" && req.method === "GET") {
        sendJson(res, 200, { chats: await DirectChat.list() });
        return true;
    }

    if (pathname === "/api/chats" && req.method === "POST") {
        sendJson(res, 201, { chat: await DirectChat.create() });
        return true;
    }

    /* before CHAT_PATH: the regex would match "models" as a chat id */
    if (pathname === "/api/chats/models" && req.method === "GET") {
        const refresh = new URL(req.url, "http://localhost").searchParams.get("refresh") === "1";
        const { groups, errors } = await chatModelGroups(ctx.runtime.settings, { refresh });
        sendJson(res, 200, { groups, errors });
        return true;
    }

    const match = CHAT_PATH.exec(pathname);

    if (!match) return false;

    const id = decodeURIComponent(match[1]);

    if (match[2] === "/pin" && req.method === "PUT") {

        const body = await jsonBody(req, 4 * 1024);
        const chat = await DirectChat.setPinned(id, body.pinned === true);

        sendJson(res, 200, { chat });
        return true;
    }

    if (match[2] === "/title" && req.method === "PUT") {

        const body = await jsonBody(req, 4 * 1024);

        sendJson(res, 200, { chat: await DirectChat.rename(id, body.title) });
        return true;
    }

    if (match[2] === "/stop" && req.method === "POST") {
        sendJson(res, 200, { stopped: DirectChat.stop(id) });
        return true;
    }

    if (match[2] === "/messages" && req.method === "POST") {

        const settings = ctx.runtime.settings;
        const limit = Number(settings.get("CHAT_MAX_ATTACHMENT_BYTES")) || 5000000;
        /* eight files of the largest size, base64-encoded, plus the text */
        const body = await jsonBody(req, Math.ceil(limit * 8 * 1.4) + 512 * 1024);
        const chat = await DirectChat.send(id, body, {
            callAI: typeof ctx.runtime.callAI === "function" ? options => ctx.runtime.callAI(options) : null,
            endpointFor: typeof ctx.runtime.endpointFor === "function" ? (...args) => ctx.runtime.endpointFor(...args) : null,
            settings
        });

        sendJson(res, 200, { chat });
        return true;
    }

    if (match[2]) return false;

    if (req.method === "GET") {
        sendJson(res, 200, { chat: await DirectChat.get(id) });
        return true;
    }

    if (req.method === "DELETE") {
        await DirectChat.remove(id);
        sendJson(res, 200, { ok: true });
        return true;
    }

    return false;
}


module.exports = async function homeRoutes(ctx, request) {

    if (request.pathname.startsWith("/api/dashboard")) {
        return dashboardRoutes(ctx, request);
    }

    if (request.pathname.startsWith("/api/chats")) {
        return chatRoutes(ctx, request);
    }

    return false;
};
