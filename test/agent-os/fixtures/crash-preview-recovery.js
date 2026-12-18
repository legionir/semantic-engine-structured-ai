"use strict";

// Only used in a child writing a disposable fixture. The parent forcibly
// stops it once it signals the chosen transaction boundary.
const fs = require("node:fs");
const path = require("node:path");
const backup = require("../../../agent/os/Backup");
const ownerBackup = require("../../../agent/os/OwnerLayoutBackup");
const catalog = require("../../../agent/os/Catalog");
const { stores, serviceUpgrade } = require("./recovery-scenarios");
const [, , mode, root, boundary, backupPath] = process.argv;

function checkpoint() {
    fs.writeSync(1, "preview transaction checkpoint\n");
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 15000);
    throw new Error("The recovery fixture did not terminate the child.");
}

if (mode === "restore-commit") {
    const original = fs.unlinkSync.bind(fs);
    fs.unlinkSync = name => {
        if (path.basename(name) !== ".restore-in-progress") return original(name);
        if (boundary === "after") original(name);
        checkpoint();
    };
    backup.restoreBackup(root, backupPath);
} else if (mode === "restore-owner") {
    const original = fs.renameSync.bind(fs);
    fs.renameSync = (from, to) => {
        if (path.basename(to) !== "agent-os-owner" || !path.basename(path.dirname(to)).startsWith("agent-os-restored-layout-")) return original(from, to);
        if (boundary === "after") original(from, to);
        checkpoint();
    };
    ownerBackup.restoreLayout(root, backupPath);
} else if (mode === "export") {
    const original = fs.linkSync.bind(fs);
    fs.linkSync = (from, to) => to === backupPath ? checkpoint() : original(from, to);
    backup.exportBackup(root, backupPath);
} else {
    const original = fs.renameSync.bind(fs);
    const reviewed = mode === "reviewed-service-rollback";
    const serviceMode = reviewed || /^(?:guarded-)?service-(?:update|rollback)$/.test(mode);
    const installMode = ["static-install", "guarded-remove", "guarded-disable"].includes(mode);
    const matches = to => mode === "restore" ? path.basename(to) === "tasks.json" &&
        path.dirname(path.dirname(to)) === root && path.basename(path.dirname(to)).startsWith("agent-os-restored-") :
        to === path.join(root, (serviceMode || installMode) ? stores.catalog.file : stores[mode].file);
    fs.renameSync = (from, to) => {
        if (!matches(to)) return original(from, to);
        if (boundary === "after") original(from, to);
        return checkpoint();
    };
    if (mode === "restore") backup.restoreBackup(root, backupPath);
    else if (serviceMode) serviceUpgrade.act(root, mode.endsWith("rollback"), reviewed ? { expectedReview: backupPath } : { expectedLifecycle: backupPath });
    else if (installMode) {
        const meta = { actor: "local-fixture", correlationId: "install-transaction" };
        if (mode === "static-install") catalog.register(root, serviceUpgrade.provider, meta);
        else if (mode === "guarded-remove") catalog.remove(root, serviceUpgrade.provider, meta, { expectedLifecycle: backupPath });
        else catalog.setEnabled(root, serviceUpgrade.provider, false, meta, { expectedLifecycle: backupPath });
    }
    else stores[mode].update(root, boundary);
}
