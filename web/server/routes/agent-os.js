"use strict";

const path = require("path");
const core = require("../../../agent");
const { sendJson } = require("../Response");
const { readBytes } = require("../RequestBody");
const themeRoutes = require("./agent-os-appearance");
const systemSettingKeys = ["MAX_ITERATIONS", "MAX_RUN_MS", "RUN_HISTORY_LIMIT"];
const maxNotesRequest = 100 * 1024;

function pageNumber(params, key, fallback, min, max) {
    const values = params.getAll(key);
    if (values.length === 0) return fallback;
    if (values.length !== 1 || !/^(0|[1-9]\d{0,5})$/.test(values[0])) return null;
    const number = Number(values[0]);
    return number >= min && number <= max ? number : null;
}

async function notesResponse(root, req, res, reply, enabled) {
    if (!enabled) {
        reply(404, "OS_NOTES_DISABLED", "Agent OS Notes is disabled.");
        return;
    }
    try {
        if (req.method === "GET") sendJson(res, 200, core.AgentOsNotes.read(root));
        else {
            if (Number(req.headers["content-length"]) > maxNotesRequest) {
                reply(413, "OS_NOTES_TOO_LARGE", "The request is too large.");
                return;
            }
            if (!/^application\/json(?:\s*;|$)/i.test(req.headers["content-type"] || "")) {
                reply(415, "OS_NOTES_UNSUPPORTED_MEDIA", "Use application/json.");
                return;
            }
            const bytes = await readBytes(req, { maxBytes: maxNotesRequest, tooLargeStatus: 413 });
            const input = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
            sendJson(res, 200, core.AgentOsNotes.save(root, input));
        }
    } catch (error) {
        if (error.code === "OS_NOTES_INVALID" || error.status === 400 || error instanceof SyntaxError || error.code === "ERR_ENCODING_INVALID_ENCODED_DATA") {
            reply(400, "OS_NOTES_INVALID", "Supply an expected revision and a note no larger than 16 KiB.");
        } else if (error.code === "OS_NOTES_CONFLICT") reply(409, error.code, "The note changed; reload before saving.");
        else if (error.code === "RUN_LOCKED") reply(409, "OS_NOTES_BUSY", "The Notes store is busy; try again.");
        else if (error.status === 413) reply(413, "OS_NOTES_TOO_LARGE", "The request is too large.");
        else {
            core.LogStore.logs.warn("agent-os", `Could not access Notes (${error.code || error.name}).`);
            reply(503, "OS_NOTES_UNAVAILABLE", "The Notes store could not be opened.");
        }
    }
}

async function ownerDesktop(runtime, request, reply) {
    const { req, res, claims, passwordSessionAuthenticated, url } = request;
    if (passwordSessionAuthenticated !== true || !core.ConsoleAuth.authorizeAdmin(claims).ok) {
        return reply(403, "OS_OWNER_DESKTOP_FORBIDDEN", "The private Desktop requires the configured owner's Console password session.");
    }
    if (runtime.settings.get("AGENT_OS_ENABLE_OWNER_DESKTOP") !== "1") return reply(404, "OS_OWNER_DESKTOP_DISABLED", "Owner Desktop storage is disabled.");
    if (url.search) return reply(400, "OS_OWNER_DESKTOP_INVALID", "This route does not take a query string.");
    const store = core.AgentOsOwnerDesktop;
    try {
        if (req.method === "GET") {
            const data = store.read();
            const targets = new Set([...(data.layout?.pins || []), ...(data.layout?.windows.map(row => row.id) || [])]);
            const projectIds = new Set([...targets].map(store.projectIdForTarget).filter(Boolean));
            const projects = projectIds.size ? runtime.projects.registry().list().filter(record => projectIds.has(record.id)).map(({ id, name }) => ({ id, name })) : [];
            const packages = new Set([...targets].filter(id => id.startsWith("card:")).map(id => id.slice(5)));
            const catalogRoot = runtime.settings.get("AGENT_OS_DECLARATIVE_CATALOG");
            const cards = packages.size && catalogRoot && path.isAbsolute(catalogRoot) ? await core.AgentOsCatalog.cardsForDesktop(catalogRoot, packages) : [];
            return sendJson(res, 200, { ...data, targets: { projects, cards } });
        }
        if (Number(req.headers["content-length"]) > store.MAX_BYTES) return reply(413, "OS_OWNER_DESKTOP_TOO_LARGE", "The layout request is too large.");
        if (!/^application\/json(?:\s*;|$)/i.test(req.headers["content-type"] || "")) return reply(415, "OS_OWNER_DESKTOP_UNSUPPORTED_MEDIA", "Use application/json.");
        const bytes = await readBytes(req, { maxBytes: store.MAX_BYTES, tooLargeStatus: 413 });
        const input = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
        return sendJson(res, 200, store.save(input));
    } catch (error) {
        if (error.status === 413) return reply(413, "OS_OWNER_DESKTOP_TOO_LARGE", "The layout request is too large.");
        if (error.code === "OS_OWNER_DESKTOP_INVALID" || error instanceof SyntaxError || error.status === 400 || error.code === "ERR_ENCODING_INVALID_ENCODED_DATA") {
            return reply(400, "OS_OWNER_DESKTOP_INVALID", "The layout request is invalid.");
        }
        if (error.code === "OS_OWNER_DESKTOP_CONFLICT" || error.code === "RUN_LOCKED") {
            return reply(409, error.code === "RUN_LOCKED" ? "OS_OWNER_DESKTOP_BUSY" : error.code, "The saved Desktop changed or is busy. Your current layout is still here.");
        }
        core.LogStore.logs.warn("agent-os", `Owner Desktop unavailable (${error.code || error.name}).`);
        return reply(503, "OS_OWNER_DESKTOP_UNAVAILABLE", "The private Desktop store could not be opened.");
    }
}

function systemSnapshot(settings) {
    const settingsRows = systemSettingKeys.flatMap(key => {
        const definition = settings.definitionOf(key);
        if (definition.secret || definition.type !== "number" || definition.format) return [];
        const { value, source } = settings.describe(definition);
        if (!Number.isFinite(value) || !["default", "environment", "override"].includes(source)) return [];
        return [{ key, value, source }];
    });
    const { rss, heapUsed } = process.memoryUsage();
    return { schemaVersion: 1, settings: settingsRows, core: { rssBytes: rss, heapUsedBytes: heapUsed, uptimeSeconds: Math.floor(process.uptime()) } };
}

module.exports = async function agentOsRoutes(ctx, request) {
    if (await themeRoutes(ctx, request)) return true;
    const { pathname, req, res, claims, url } = request;
    const isOwner = pathname === "/api/agent-os/v1/owner-desktop" && ["GET", "PUT"].includes(req.method);
    const isNotes = pathname === "/api/agent-os/v1/notes" && ["GET", "PUT"].includes(req.method);
    const isCards = pathname === "/api/agent-os/v1/cards" && req.method === "GET";
    const isHistory = pathname === "/api/agent-os/v1/package-history" && req.method === "GET";
    const isSystem = pathname === "/api/agent-os/v1/system" && req.method === "GET";
    const isCoreResources = pathname === "/api/agent-os/v1/core-resource-status" && req.method === "GET";
    const isValidation = pathname === "/api/agent-os/v1/validation-status" && req.method === "GET";
    if (!isCards && !isNotes && !isSystem && !isCoreResources && !isHistory && !isValidation && !isOwner) return false;
    const reply = (status, code, error) => sendJson(res, status, { schemaVersion: 1, code, error });
    if (isOwner) { await ownerDesktop(ctx.runtime, request, reply); return true; }
    if (!core.ConsoleAuth.authorizeAdmin(claims).ok) {
        const code = isValidation ? "OS_VALIDATION_FORBIDDEN" : (isSystem || isCoreResources) ? "OS_SYSTEM_FORBIDDEN" : isNotes ? "OS_NOTES_FORBIDDEN" : "OS_CATALOG_FORBIDDEN";
        reply(403, code, "An admin console session is required.");
        return true;
    }
    if (isSystem) { sendJson(res, 200, systemSnapshot(ctx.runtime.settings)); return true; }
    if (isCoreResources) {
        if (url.search) reply(400, "OS_CORE_RESOURCES_QUERY", "This route does not take a query string.");
        else {
            try { sendJson(res, 200, core.AgentOsCoreResources.sampleCoreResources()); }
            catch { reply(503, "OS_CORE_RESOURCES_UNAVAILABLE", "The Core resource snapshot is unavailable."); }
        }
        return true;
    }
    const { settings } = ctx.runtime;
    const root = settings.get("AGENT_OS_DECLARATIVE_CATALOG");
    if (!root || !path.isAbsolute(root)) {
        reply(404, isNotes ? "OS_NOTES_DISABLED" : "OS_CATALOG_DISABLED", "This Agent OS feature is disabled.");
        return true;
    }
    if (isNotes) { await notesResponse(root, req, res, reply, settings.get("AGENT_OS_ENABLE_NOTES") === "1"); return true; }
    if (isHistory) {
        try {
            sendJson(res, 200, await core.AgentOsCatalog.packageHistory(root));
        } catch (error) {
            core.LogStore.logs.warn("agent-os", `Could not read package history (${error.code || error.name}).`);
            reply(503, "OS_PACKAGE_HISTORY_UNAVAILABLE", "The package history could not be opened.");
        }
        return true;
    }
    if (isValidation) {
        try {
            sendJson(res, 200, await core.AgentOsValidation.snapshot(root));
        } catch (error) {
            core.LogStore.logs.warn("agent-os", `Could not read validation status (${error.code || error.name}).`);
            reply(503, "OS_VALIDATION_UNAVAILABLE", "The validation queue could not be opened.");
        }
        return true;
    }
    const offset = pageNumber(url.searchParams, "offset", 0, 0, 999999);
    const limit = pageNumber(url.searchParams, "limit", 20, 1, 50);
    const filters = url.searchParams.getAll("q");
    if (filters.length > 1 || filters[0]?.length > 100 || /[\u0000-\u001f\u007f]/.test(filters[0] ?? "")) {
        reply(400, "OS_INVALID_SEARCH", "Use one search term up to 100 characters.");
        return true;
    }
    const filter = (filters[0] ?? "").trim().toLowerCase();
    if (offset === null || limit === null) {
        reply(400, "OS_INVALID_PAGE", "Use offset 0 to 999999 and limit 1 to 50.");
        return true;
    }
    try {
        const result = await core.AgentOsCatalog.cards(root, offset, limit, filter);
        sendJson(res, 200, { ...result, notesEnabled: settings.get("AGENT_OS_ENABLE_NOTES") === "1" });
    } catch (error) {
        core.LogStore.logs.warn("agent-os", `Could not read declarative catalog (${error.code || error.name}).`);
        reply(503, "OS_CATALOG_UNAVAILABLE", "The Agent OS cards catalog could not be opened.");
    }
    return true;
};
