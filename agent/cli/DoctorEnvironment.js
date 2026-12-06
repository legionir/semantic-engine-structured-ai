"use strict";

const path = require("path");
const SystemOverlap = require("../projects/SystemOverlap");

function check(name, status, detail, hint) {
    return { name, status, detail, ...(hint ? { hint } : {}) };
}

function resourceChecks() {

    try {

        const resources = require("../runtime/SystemResources").snapshot();
        const checks = [];
        const availableMb = Math.round(resources.memory.available_bytes / (1024 * 1024));

        checks.push(
            resources.warnings.some(item => item.kind === "memory")
                ? check("memory", "warn", `${availableMb} MB available of ${Math.round(resources.memory.total_bytes / (1024 * 1024))} MB`, "add swap or memory; each running project needs roughly 150-300 MB")
                : check("memory", "ok", `${availableMb} MB available, ${resources.cpu.cores} CPU core(s)`)
        );

        for (const disk of resources.disks) {

            if (disk.error) {
                continue;
            }

            const freeMb = Math.round(disk.free_bytes / (1024 * 1024));
            const low = resources.warnings.some(item => item.kind === "disk" && item.path === disk.path);

            checks.push(
                low
                    ? check(`disk (${disk.label})`, "warn", `${freeMb} MB free at ${disk.path}`, "free some space: clones, node_modules and browser downloads need room")
                    : check(`disk (${disk.label})`, "ok", `${freeMb} MB free at ${disk.path}`)
            );
        }

        return checks;

    } catch (error) {

        return [check("resources", "warn", `could not be measured: ${error.message}`)];
    }
}


function sandboxCheck() {

    try {

        const sandbox = require("../tools/process/SandboxDoctor").diagnose();

        return check(
            "process sandbox",
            sandbox.ok ? "ok" : "warn",
            `mode ${sandbox.mode}, ${sandbox.status}${sandbox.engine && sandbox.engine !== "none" ? ` (${sandbox.engine})` : ""}`,
            sandbox.ok ? null : (sandbox.warnings || []).join(" ")
        );

    } catch (error) {

        return check("process sandbox", "warn", `could not be checked: ${error.message}`);
    }
}


/*
| The workspace and the registered projects kept apart from the runtime's
| code and its data home (agent/projects/SystemOverlap.js).
*/
function separationCheck(workspace, listProjects) {

    const allowed = SystemOverlap.overlapAllowed();
    const hint = "choose a folder outside them (-w <dir>, a separate PROJECTS_ROOT), or set ALLOW_SYSTEM_WORKSPACE=true to develop Structured AI with itself";

    const found = [];
    const overlap = SystemOverlap.systemOverlap(workspace);

    if (overlap) found.push(`the workspace ${SystemOverlap.describeOverlap(workspace, overlap)}`);

    let projects = [];

    try {
        projects = listProjects();
    } catch {
        projects = [];
    }

    for (const project of projects) {
        const hit = project && SystemOverlap.systemOverlap(project.rootPath);
        if (hit) found.push(`project ${project.name || project.id}: ${SystemOverlap.describeOverlap(project.rootPath, hit)}`);
    }

    if (found.length === 0) {
        return check("system separation", "ok", "the workspace and the projects are apart from the code and the data home");
    }

    return check(
        "system separation",
        allowed || !overlap ? "warn" : "fail",
        `${found.join("; ")}${allowed ? " (allowed by ALLOW_SYSTEM_WORKSPACE)" : ""}`,
        allowed ? null : hint
    );
}


/* The folder the server would work in: -w, WORKSPACE_ROOT, else the workspace's default project. */
function effectiveWorkspace(options, settings) {

    const chosen = options.workspace || settings.get("WORKSPACE_ROOT");

    return chosen ? path.resolve(chosen) : SystemOverlap.defaultWorkspace();
}

module.exports = { resourceChecks, sandboxCheck, separationCheck, effectiveWorkspace };
