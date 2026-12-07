"use strict";

/*
|--------------------------------------------------------------------------
| Tracked files stay untouched (plan T1)
|--------------------------------------------------------------------------
|
| A test that edits a file of the checkout and restores it leaves the
| repository broken when it is killed in between, and other tests running
| at the same time see the edit. The runner takes the size and mtime of
| every `git ls-files` entry before the suite and compares after; any
| difference fails the run and names the file.
|--------------------------------------------------------------------------
*/

const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");


/* null outside a git checkout (a release tarball): nothing to compare */
function snapshot(root) {

    const listed = spawnSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8", windowsHide: true });

    if (listed.status !== 0 || listed.error) return null;

    const state = new Map();

    for (const file of listed.stdout.split("\0").filter(Boolean)) {
        try {
            const stats = fs.statSync(path.join(root, file));
            state.set(file, `${stats.size}:${stats.mtimeMs}`);
        } catch {
            state.set(file, "missing"); /* deleted in the working tree: compared as such */
        }
    }

    return state;
}


/* files whose size or mtime changed between two snapshots */
function changed(before, after) {

    if (!before || !after) return [];

    return [...before.keys()].filter(file => before.get(file) !== after.get(file));
}


module.exports = { snapshot, changed };
