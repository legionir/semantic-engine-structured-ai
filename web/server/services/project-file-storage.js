"use strict";

const core = require("../../../agent");
const { FileManager } = require("../console/file-manager");

// Trusted Console adapter. The caller must apply the existing admin and
// feature gates before creating it. No untrusted App or Worker calls it.
// `projectRoot` is the server's resolver, never a filesystem path from HTTP.
function openConsoleProjectStorage(shared, projectId) {
    const settings = shared.runtime.settings;
    return new FileManager({
        root: shared.projectRoot(projectId),
        maxBytes: () => Number(settings.get("CONSOLE_FILE_MAX_BYTES")) || 2 * 1024 * 1024,
        listMax: () => Number(settings.get("CONSOLE_FILE_LIST_MAX")) || 5000,
        probeBytes: () => Number(settings.get("BINARY_PROBE_BYTES")) || 8192
    });
}

// Best-effort operational audit. No paths, contents, request bodies or
// credential identities. Unauthenticated, disabled and unresolved requests
// never reach an opened project adapter. This is not a transaction log.
async function auditConsoleProjectStorage(shared, projectId, action, passwordSession, operation) {
    const storage = openConsoleProjectStorage(shared, projectId);
    const record = outcome => core.AuditLog.recordAudit(shared.logs, {
        tool: `console_files_${action}`, decision: "allow",
        project_id: projectId ? core.EventRedactor.maskText(projectId) : null
    }, { actor: passwordSession ? "Console password session" : "Console admin credential", outcome });
    let result;
    try {
        result = await operation(storage);
    } catch (error) {
        record(error.status === 403 ? "refused" : "failed");
        throw error;
    }
    // Preparing a source or archive does not prove that the client received it.
    record(action === "download" ? "prepared" : "done");
    return result;
}

module.exports = { openConsoleProjectStorage, auditConsoleProjectStorage };
