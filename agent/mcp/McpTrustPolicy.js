"use strict";

/*
|--------------------------------------------------------------------------
| MCP trust / visibility policy — EXECUTION_PLAN Phase 20
|--------------------------------------------------------------------------
|
| Trust (trusted / default / restricted) and Phase 9 project scope live
| here so the manager only asks "is this server visible / trusted".
|--------------------------------------------------------------------------
*/

const settings = require("../config");


/* A project-scoped server is visible only to explicitly listed projects. */
function serverVisibleTo(config, projectId) {

    if (!config) {
        return false;
    }

    if ((config.scope || "global") !== "project") {
        return true;
    }

    const list = config.projects || [];

    return Boolean(projectId) && list.includes(projectId);
}


function isUntrustedStdio(config) {

    if (!config) {
        return false;
    }

    if (config.transport !== "stdio" || !["project", "workspace"].includes(config.source)) {
        return false;
    }

    /* plan D8: the folder's own trust (WorkspaceTrust) starts it; the
       setting trusts project MCP configuration everywhere */
    return settings.get("MCP_TRUST_PROJECT_CONFIG") !== true && !folderTrusted(config);
}


function folderTrusted(config) {

    const root = config.sandbox?.root || config.workspaceRoot;

    try {
        return Boolean(root) && require("../projects/WorkspaceTrust").isTrusted(root) === true;
    } catch {
        return false; /* an unreadable trust store trusts nothing */
    }
}


function isActive(config) {

    if (!config || config.enabled === false) {
        return false;
    }

    if (config.oauth && ["project", "workspace"].includes(config.source) &&
        settings.get("MCP_TRUST_PROJECT_CONFIG") !== true && !folderTrusted(config)) return false;
    return !isUntrustedStdio(config);
}


module.exports = {
    serverVisibleTo,
    isUntrustedStdio,
    isActive
};
