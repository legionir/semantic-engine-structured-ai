"use strict";

const path = require("path");
const core = require("../../../agent");
const { sendJson } = require("../Response");

function pageNumber(params, key, fallback, min, max) {
    const values = params.getAll(key);
    if (values.length === 0) return fallback;
    if (values.length !== 1 || !/^(0|[1-9]\d{0,5})$/.test(values[0])) return null;
    const number = Number(values[0]);
    return number >= min && number <= max ? number : null;
}

module.exports = async function agentOsRoutes(_ctx, request) {
    const { pathname, req, res, claims, url } = request;
    if (pathname !== "/api/agent-os/v1/cards" || req.method !== "GET") return false;
    const reply = (status, code, error) => sendJson(res, status, { schemaVersion: 1, code, error });
    if (!core.ConsoleAuth.authorizeAdmin(claims).ok) {
        reply(403, "OS_CATALOG_FORBIDDEN", "An admin console session is required for Agent OS cards.");
        return true;
    }
    const root = process.env.AGENT_OS_DECLARATIVE_CATALOG;
    if (!root || !path.isAbsolute(root)) {
        reply(404, "OS_CATALOG_DISABLED", "Agent OS cards are disabled.");
        return true;
    }
    const offset = pageNumber(url.searchParams, "offset", 0, 0, 999999);
    const limit = pageNumber(url.searchParams, "limit", 20, 1, 50);
    if (offset === null || limit === null) {
        reply(400, "OS_INVALID_PAGE", "Use offset 0 to 999999 and limit 1 to 50.");
        return true;
    }
    try {
        sendJson(res, 200, await core.AgentOsCatalog.cards(root, offset, limit));
    } catch (error) {
        core.LogStore.logs.warn("agent-os", `Could not read declarative catalog (${error.code || error.name}).`);
        reply(503, "OS_CATALOG_UNAVAILABLE", "The Agent OS cards catalog could not be opened.");
    }
    return true;
};
