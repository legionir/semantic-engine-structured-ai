"use strict";

const core = require("../../../agent");
const { FileManager } = require("../console/file-manager");
const { searchFolder } = require("../console/file-name-search");
const { sendJson } = require("../Response");

const auditedActions = new Set(["create", "delete", "read", "save", "move", "copy", "extract", "download", "upload"]);

// The only storage-service entry point uses the existing Console request
// gate. A raw filesystem adapter is never returned to an unaudited caller.
function consoleFileStorageForRequest(shared, request) {
    if (request.requireAdmin() !== false) return null;
    const settings = shared.runtime.settings;
    if (!settings.get("CONSOLE_FILE_MANAGER_ENABLED")) {
        sendJson(request.res, 403, { error: "The file manager is disabled (CONSOLE_FILE_MANAGER_ENABLED=false)." });
        return null;
    }

    const actor = request.passwordSessionAuthenticated ? "Console password session" : "Console admin credential";
    // Exact IDs resolve through the existing server registry. The intentionally
    // supported legacy default is selected by that resolver, not a path input.
    const project = projectId => new FileManager({
        root: shared.projectRoot(projectId),
        maxBytes: () => Number(settings.get("CONSOLE_FILE_MAX_BYTES")) || 2 * 1024 * 1024,
        listMax: () => Number(settings.get("CONSOLE_FILE_LIST_MAX")) || 5000,
        probeBytes: () => Number(settings.get("BINARY_PROBE_BYTES")) || 8192
    });
    const requireExactProject = projectId => {
        if (typeof projectId !== "string" || !projectId) throw Object.assign(new Error("Choose one workspace for this listed review."), { status: 400 });
    };

    return Object.freeze({
        list(projectId, folder, { reviewed, deleteView } = {}) {
            if (reviewed) requireExactProject(projectId);
            return project(projectId).list(folder, { copyProject: reviewed ? projectId : "", deleteProject: deleteView ? projectId : undefined });
        },
        search(projectId, folder, term, signal) {
            requireExactProject(projectId);
            return searchFolder(project(projectId), projectId, folder, term, signal);
        },
        async audited(projectId, action, operation) {
            if (!auditedActions.has(action)) throw Object.assign(new Error("Unknown Console storage operation."), { status: 403 });
            const storage = project(projectId);
            // Best-effort operational audit, not a transaction log. No paths,
            // body, credential value or claimed completion of a download.
            const record = outcome => core.AuditLog.recordAudit(shared.logs, {
                tool: `console_files_${action}`, decision: "allow",
                project_id: projectId ? core.EventRedactor.maskText(projectId) : null
            }, { actor, outcome });
            let result;
            try { result = await operation(storage); }
            catch (error) {
                record(error.status === 403 ? "refused" : "failed");
                throw error;
            }
            record(action === "download" ? "prepared" : "done");
            return result;
        }
    });
}

module.exports = { consoleFileStorageForRequest };
