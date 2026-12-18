"use strict";

const fs = require("node:fs");
const { exportProjectSettings } = require("../../../agent/os/ProjectSettingsBackup");
const [central, project, archive] = process.argv.slice(2);
const actualOpen = fs.openSync;
const actualClose = fs.closeSync;
let watched;
let changed = false;
fs.openSync = function (target, ...args) {
    const fd = actualOpen.call(this, target, ...args);
    if (target === central && !changed) watched = fd;
    return fd;
};
fs.closeSync = function (fd) {
    const result = actualClose.call(this, fd);
    if (fd === watched && !changed) {
        changed = true;
        fs.writeFileSync(central, JSON.stringify({ version: "1", settings: { MAX_ITERATIONS: 47 } }) + "\n");
    }
    return result;
};
try {
    exportProjectSettings(project, archive);
    process.exitCode = 1;
} catch (error) {
    if (changed && error.code === "OS_PROJECT_SETTINGS_SOURCE_CHANGED" && !fs.existsSync(archive)) process.exitCode = 0;
    else throw error;
}
