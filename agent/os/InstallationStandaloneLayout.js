"use strict";

// The current staged image carries data-home project overlays. Managed
// Console projects instead use a per-workspace agent directory. Do not treat
// an empty directory or a matching ID as evidence that both layouts agree.
const fs = require("node:fs");
const path = require("node:path");
const { ContractError } = require("./Contracts");
const bad = () => new ContractError("OS_INSTALL_RESTORE_STANDALONE_LAYOUT", "This image can be reviewed only for separate standalone project roots.");

function disjoint(a, b) {
    const contained = (outer, inner) => {
        const relative = path.relative(outer, inner);
        return !relative || (!path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(`..${path.sep}`));
    };
    return !contained(a, b) && !contained(b, a);
}

function managedRootIdentity(root) {
    if (typeof root !== "string" || !path.isAbsolute(root) || fs.realpathSync(root) !== root) throw bad();
    const info = fs.lstatSync(root, { bigint: true });
    if (!info.isDirectory() || info.uid !== BigInt(process.geteuid()) || (info.mode & 0o077n) || !info.ino) throw bad();
    return `${info.dev}:${info.ino}:${info.birthtimeNs}:${info.ctimeNs}`;
}

// Trusted fixture composition only. `plan` is a fresh result of held image
// review, not input accepted from an archive. No registry or config writes.
function standaloneActivation(plan, managedProjectsRoot) {
    if (process.platform !== "linux") throw bad();
    try {
        const identity = managedRootIdentity(managedProjectsRoot);
        if (!disjoint(plan.targetRoot, managedProjectsRoot) || fs.readdirSync(managedProjectsRoot).length !== 0) throw bad();
        const dataHome = path.join(plan.targetRoot, "installation");
        const projects = plan.workspaces.map(row => ({ projectId: row.destinationProjectId, root: row.directory,
            profile: path.join(dataHome, "projects", row.destinationProjectId, "project.json") }));
        if (managedRootIdentity(managedProjectsRoot) !== identity) throw bad();
        return { schemaVersion: 1, dataHome, managedProjectsRoot, projects };
    } catch { throw bad(); }
}

module.exports = { standaloneActivation };
