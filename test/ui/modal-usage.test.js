"use strict";

/*
| UI-2.1 lock-in (no browser needed).
| A new dialog opens through openDialog (web/public/app/dialog.js): a Modal
| from 640px up, the shared bottom sheet on phones. Modal.open( is called
| directly only by the dialogs below, which stay Modals on purpose:
|   - pages and full-screen tools (Terminal, Files, Projects, Settings,
|     Logs, Usage, System, Processes, Preview, Schedules, Changes, the
|     execution/events/plan panels, Discussion, review): a phone draws
|     them as a page or a full dialog, not a half sheet;
|   - the approval request: tab switches must never close it (plan S7);
|   - the file editor (files-extras openWithFooter): it asks before closing
|     (beforeClose), which the sheet's Back and swipe cannot honour;
|   - dialog.js itself, the desktop path and the fallback.
| A count may only go down; a file not listed may not call it at all.
*/

const assert = require("assert");
const fs = require("fs");
const path = require("path");

const PUBLIC_DIR = path.join(__dirname, "..", "..", "web", "public");
const CALL = /\bModal\.open\(/g;

const ALLOWED = {
    "app/approval-state.js": 1,
    "app/changes-controller.js": 1,
    "app/dialog.js": 2,
    "app/discussion-controller.js": 1,
    "app/execution-view.js": 1,
    "app/files-extras.js": 1,
    "app/logs-controller.js": 1,
    "app/panels-controller.js": 3,
    "app/preview-controller.js": 1,
    "app/processes-controller.js": 1,
    "app/project-manager.js": 2,
    "app/quality-controller.js": 1,
    "app/schedules-controller.js": 1,
    "app/settings-controller.js": 2,
    "app/system-view.js": 1,
    "app/terminal-controller.js": 1,
    "app/usage-view.js": 1
};

function collect(dir, acc) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            if (entry.name !== "vendor") collect(full, acc);
        } else if (/\.(js|html)$/.test(entry.name)) {
            acc.push(full);
        }
    }
    return acc;
}

/* comments do not count: only calls */
const stripComments = text => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

const results = [];

function test(name, fn) {
    try {
        fn();
        results.push(true);
        console.log("  ok   " + name);
    } catch (error) {
        results.push(false);
        console.log("  FAIL " + name + "\n       " + error.message);
    }
}

const counts = {};
for (const file of collect(PUBLIC_DIR, [])) {
    const rel = path.relative(PUBLIC_DIR, file).split(path.sep).join("/");
    if (rel === "modal.js") continue;
    const found = (stripComments(fs.readFileSync(file, "utf8")).match(CALL) || []).length;
    if (found) counts[rel] = found;
}

test("no new Modal.open( call: new dialogs use openDialog (dialog.js)", () => {
    const over = Object.entries(counts)
        .filter(([file, count]) => count > (ALLOWED[file] || 0))
        .map(([file, count]) => `${file}: ${count} (allowed ${ALLOWED[file] || 0})`);
    assert.deepStrictEqual(over, [], "use openDialog from app/dialog.js instead:\n" + over.join("\n"));
});

test("the allowlist shrinks with the code: no stale entry", () => {
    const stale = Object.entries(ALLOWED)
        .filter(([file, count]) => (counts[file] || 0) < count)
        .map(([file, count]) => `${file}: ${counts[file] || 0} (listed ${count})`);
    assert.deepStrictEqual(stale, [], "lower these counts:\n" + stale.join("\n"));
});

test("the migrated dialogs open through openDialog", () => {
    for (const file of ["operator-api.js", "options-sheet.js", "model-picker.js", "history-controller.js", "palette-controller.js"]) {
        assert.match(fs.readFileSync(path.join(PUBLIC_DIR, "app", file), "utf8"), /openDialog\(/, file);
    }
});

const failed = results.filter(ok => !ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
