"use strict";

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

module.exports = { openConsoleProjectStorage };
