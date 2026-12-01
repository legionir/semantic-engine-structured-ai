"use strict";

/*
|--------------------------------------------------------------------------
| Append queue (plan D6)
|--------------------------------------------------------------------------
|
| The one write path of the event store and the journal: appends to a file
| run in order on its own chain, flush() waits for every chain, and a write
| that fails is reported to the application log (once per file and error,
| so a full disk does not flood it) instead of disappearing.
|--------------------------------------------------------------------------
*/

const fs = require("fs");
const path = require("path");

const chains = new Map();     /* file → the promise of its last append */
const reported = new Map();   /* file → the last error message logged */


function report(source, file, error) {

    const message = error && error.message ? error.message : String(error);

    if (reported.get(file) === message) return;
    reported.set(file, message);

    try {
        /* lazy: the log store reads settings, which load the event bus */
        require("../runtime/LogStore").logs.error(source, `could not write ${file}: ${message}`, { file, code: error && error.code });
    } catch {
        /* no log store (a bare script): the result still says false */
    }
}


/* Appends `text` to `file` after the earlier appends to it; resolves true/false */
function append(file, text, { source = "persistence", fileMode = 0o600, dirMode = 0o700, onError = null } = {}) {

    const previous = chains.get(file) || Promise.resolve();

    const next = previous.then(async () => {
        try {
            await fs.promises.mkdir(path.dirname(file), { recursive: true, mode: dirMode });
            await fs.promises.appendFile(file, text, { encoding: "utf8", mode: fileMode });
            reported.delete(file);
            return true;
        } catch (error) {
            report(source, file, error);
            if (onError) onError(error);
            return false;
        }
    });

    chains.set(file, next);
    void next.finally(() => {
        if (chains.get(file) === next) chains.delete(file);
    });

    return next;
}


/* Waits for every queued append */
function flush() {

    return Promise.all([...chains.values()]);
}


module.exports = {
    append,
    flush,
    report
};
