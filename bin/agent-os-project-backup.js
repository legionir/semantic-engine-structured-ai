#!/usr/bin/env node
"use strict";

const path = require("node:path");
const { exportProjectSettings, verifyProjectSettings, restoreProjectSettings } = require("../agent/os/ProjectSettingsBackup");
const [command, first, second, ...extra] = process.argv.slice(2);
const usage = "Usage: node bin/agent-os-project-backup.js export PROJECT_ID FILE | verify FILE | restore NEW_PARENT FILE";

try {
    if (!first || extra.length || !["export", "verify", "restore"].includes(command) || (command === "verify") === Boolean(second)) {
        console.error(usage);
        process.exitCode = 2;
    } else {
        const result = command === "export" ? exportProjectSettings(first, path.resolve(second)) :
            command === "verify" ? verifyProjectSettings(path.resolve(first)) : restoreProjectSettings(path.resolve(first), path.resolve(second));
        console.log(JSON.stringify(result, null, 2));
    }
} catch (error) {
    if (error.code?.startsWith("OS_")) console.error(`${error.code}: ${error.message}`);
    else console.error("OS_PROJECT_SETTINGS_BACKUP_ERROR: Could not finish the requested operation. Existing projects were not modified.");
    process.exitCode = 1;
}
