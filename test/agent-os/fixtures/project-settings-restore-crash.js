"use strict";

const path = require("node:path");
const AtomicFile = require("../../../agent/persistence/AtomicFile");
const { restoreProjectSettings, restoreSealedProjectSettings } = require("../../../agent/os/ProjectSettingsBackup");
const { readTuningKey } = require("../../../agent/os/ProjectTuningEncryption");
const original = AtomicFile.writeFile;
AtomicFile.writeFile = (target, ...rest) => {
    const result = original(target, ...rest);
    if (path.basename(target) === ".profile-staged") {
        // The small IPC record fits in one write. Block before the actual publisher can continue.
        process.send(path.dirname(path.dirname(target)));
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10_000);
        throw new Error("The fixture was not interrupted before its timeout.");
    }
    return result;
};
const [parent, file, reviewed] = process.argv.slice(2);
if (reviewed) {
    const key = readTuningKey(0);
    try { restoreSealedProjectSettings(parent, file, key, reviewed); }
    finally { key.fill(0); }
} else restoreProjectSettings(parent, file);
