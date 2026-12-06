"use strict";

/*
| UI-2.6: create a git repository in a project folder that has none, so
| task snapshots (per-task diff and revert) become available. Lives in
| its own module so RunSnapshots.js keeps the size its audit pinned.
*/

const fs = require("fs");
const { git, hasGitAbove, notRepository } = require("./RunSnapshots");

async function initRepository(root) {

    if (typeof root !== "string" || root === "" || !fs.existsSync(root)) {
        throw notRepository(root);
    }

    if (hasGitAbove(root)) {
        throw Object.assign(new Error(`a git repository already exists above ${root}`), { code: "ALREADY_A_REPOSITORY", status: 409 });
    }

    await git(root, ["init"]);

    return { initialized: true, root };
}


module.exports = { initRepository };
