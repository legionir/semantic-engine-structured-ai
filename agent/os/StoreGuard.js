"use strict";

const fs = require("fs");
const path = require("path");
const { ContractError } = require("./Contracts");

function restoreMarker(root) { return path.join(root, ".restore-in-progress"); }

function incomplete() {
    return new ContractError("OS_STORE_RESTORE_INCOMPLETE", "This Agent OS directory has an unfinished restore. Use the original data or restore a fresh copy.");
}

function requireReady(root) {
    try { fs.lstatSync(restoreMarker(root)); }
    catch (error) { if (error.code === "ENOENT") return; throw error; }
    throw incomplete();
}

async function requireReadyAsync(root) {
    try { await fs.promises.lstat(restoreMarker(root)); }
    catch (error) { if (error.code === "ENOENT") return; throw error; }
    throw incomplete();
}

module.exports = { requireReady, requireReadyAsync, restoreMarker };
