"use strict";

const core = require("../../../agent");
const { sendJson } = require("../Response");
const { readBytes } = require("../RequestBody");
const prefix = "/api/agent-os/v1/appearance/";
const scopePattern = /^(desktop|project\/([A-Za-z0-9][A-Za-z0-9._-]{0,127}))(?:\/(preview)|\/files\/([a-f0-9]{64})\/([a-f0-9]{64})\/(theme\.css|[a-z][a-z0-9-]{0,39}\.(?:png|woff2)))?$/;
const protectedHeaders = { "x-content-type-options": "nosniff", "cross-origin-resource-policy": "same-origin" };
const errors = {
    OS_THEME_INVALID: [400, "The theme request or package is invalid."],
    OS_THEME_UNAVAILABLE: [404, "The theme or reviewed revision is unavailable."],
    OS_THEME_CONFLICT: [409, "Appearance changed. Reload and preview your choice again."],
    RUN_LOCKED: [409, "Appearance storage is busy. Try again."]
};

module.exports = async function appearanceRoutes({ runtime }, request) {
    const { pathname, req, res, url, claims, passwordSessionAuthenticated, passwordSessionIsCurrent, sessionId } = request;
    if (!pathname.startsWith(prefix)) return false;
    const reply = (status, code, message) => sendJson(res, status, { schemaVersion: 1, code, error: message }, protectedHeaders);
    const run = async () => {
        const match = scopePattern.exec(pathname.slice(prefix.length));
        if (!match || url.search) return reply(404, "OS_THEME_UNAVAILABLE", "Unknown appearance route.");
        if (passwordSessionAuthenticated !== true || !sessionId || !core.ConsoleAuth.authorizeAdmin(claims).ok) {
            return reply(403, "OS_THEME_FORBIDDEN", "Desktop appearance requires the owner's Console password session.");
        }
        if (runtime.settings.get("AGENT_OS_ENABLE_DESKTOP_THEMES") !== "1") return reply(404, "OS_THEME_DISABLED", "Desktop themes are disabled.");
        const [, , project = null, isPreview, bundle, effective, filename] = match;
        const { method } = req;
        if ((isPreview && method !== "POST") || (bundle && method !== "GET") || (!isPreview && !bundle && !["GET", "PUT"].includes(method))) {
            return reply(405, "OS_THEME_METHOD", "Unsupported appearance method.");
        }
        const hasAccess = () => project === null || (core.ConsoleAuth.authorize(claims, { permission: "project:read", projectId: project }).ok &&
            runtime.projects.registry().list().some(entry => entry.id === project));
        if (!hasAccess()) return reply(404, "OS_THEME_SCOPE", "The project is unavailable in this session.");
        const service = core.AgentOsAppearance;
        const root = service.Store.localRoot();
        if (bundle) {
            const { bytes, mime } = service.file(root, sessionId, project, bundle, effective, filename);
            return res.writeHead(200, { ...protectedHeaders, "content-type": mime, "content-length": bytes.length,
                "cache-control": "private, no-store", "content-security-policy": "default-src 'none'" }).end(bytes);
        }
        if (method === "GET") return sendJson(res, 200, service.snapshot(root, project), protectedHeaders);
        if (!/^application\/json(?:\s*;|$)/i.test(req.headers["content-type"] || "")) return reply(415, "OS_THEME_MEDIA", "Use application/json.");
        const bytes = await readBytes(req, { maxBytes: 4096, tooLargeStatus: 413 });
        const input = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
        if (!passwordSessionIsCurrent()) return reply(403, "OS_THEME_FORBIDDEN", "The owner session expired.");
        if (!hasAccess()) return reply(404, "OS_THEME_SCOPE", "The project is unavailable in this session.");
        const result = isPreview ? service.preview(root, sessionId, project, input) : service.change(root, sessionId, project, input);
        return sendJson(res, 200, result, protectedHeaders);
    };
    try { await run(); }
    catch (error) {
        if (error.status === 413) reply(413, "OS_THEME_SIZE", "The appearance request is too large.");
        else if (error instanceof SyntaxError || error.code === "ERR_ENCODING_INVALID_ENCODED_DATA" || error.status === 400) reply(400, "OS_THEME_INVALID", "Invalid appearance request.");
        else if (Object.hasOwn(errors, error.code)) {
            const [status, message] = errors[error.code];
            reply(status, error.code, message);
        } else {
            core.LogStore.logs.warn("agent-os", `Desktop appearance unavailable (${error.code || error.name}).`);
            reply(503, "OS_THEME_STORAGE", "Desktop appearance storage could not be opened.");
        }
    }
    return true;
};
