"use strict";

/*
|--------------------------------------------------------------------------
| The system and the work kept apart
|--------------------------------------------------------------------------
|
| Structured AI's own files are in two places: the runtime's code (this
| checkout or install) and its data home (registry, sessions, the secret
| store, logs). A workspace or a project that overlaps either of them
| would let the agent edit its own code, its approvals or its secrets,
| and would mix the system's git history with a project's (Changes,
| snapshots, revert and git_commit would act on the system repository).
|
| "Overlap" is any of: the same folder, a folder inside it, or a folder
| that contains it (a workspace of ~ contains the data home). Inside the
| data home two folders are meant for work and are allowed:
|
|   <data home>/workspace   where a server started from inside the code works
|   <data home>/projects    where clones go when PROJECTS_ROOT is empty
|   PROJECTS_ROOT           wherever the operator put the clones
|
| ALLOW_SYSTEM_WORKSPACE=true turns the refusal off, for developing
| Structured AI with itself.
|--------------------------------------------------------------------------
*/

const fs = require("fs");
const path = require("path");

const settings = require("../config");


const RUNTIME_ROOT = path.resolve(__dirname, "..", "..");


function real(target) {

    try {
        return fs.realpathSync.native ? fs.realpathSync.native(target) : fs.realpathSync(target);
    } catch {
        return path.resolve(target);
    }
}


function caseInsensitive() {

    return process.platform === "win32" || process.platform === "darwin";
}


/* true when `target` is `root` or below it */
function within(root, target) {

    const fold = value => caseInsensitive() ? value.toLowerCase() : value;
    const relative = path.relative(fold(root), fold(target));

    return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}


function relation(system, folder) {

    if (within(system, folder)) return within(folder, system) ? "same" : "inside";
    if (within(folder, system)) return "contains";

    return null;
}


function dataHome() {

    return real(require("./ProjectStore").resolveDataHome());
}


/* The folder a server started from inside the code works in. */
function defaultWorkspace() {

    return path.join(require("./ProjectStore").resolveDataHome(), "workspace");
}


function workFolders(home) {

    const folders = [path.join(home, "workspace"), path.join(home, "projects")];
    const configured = String(settings.get("PROJECTS_ROOT") || "").trim();

    /* only a folder below the data home; PROJECTS_ROOT=<data home> must not open all of it */
    if (configured && relation(home, real(configured)) !== "same" && relation(home, real(configured)) !== "contains") {
        folders.push(real(configured));
    }

    return folders;
}


/*
| { system: "runtime" | "data", relation: "same" | "inside" | "contains",
|   path } for the first system folder `folder` overlaps, otherwise null.
*/
function systemOverlap(folder, { runtimeRoot = RUNTIME_ROOT, home } = {}) {

    if (typeof folder !== "string" || folder.trim() === "") return null;

    const target = real(folder);
    const runtime = real(runtimeRoot);

    const onRuntime = relation(runtime, target);

    if (onRuntime) return { system: "runtime", relation: onRuntime, path: runtime };

    const data = home ? real(home) : dataHome();
    const onData = relation(data, target);

    if (onData === "inside" && workFolders(data).some(work => within(work, target))) return null;
    if (onData) return { system: "data", relation: onData, path: data };

    return null;
}


function describeOverlap(folder, overlap) {

    const what = overlap.system === "runtime" ? "Structured AI's own code" : "Structured AI's data home";
    const how = {
        same: `is ${what}`,
        inside: `is inside ${what}`,
        contains: `contains ${what}`
    }[overlap.relation];

    return `${folder} ${how} (${overlap.path})`;
}


function overlapAllowed() {

    return settings.get("ALLOW_SYSTEM_WORKSPACE") === true;
}


/* Throws a 400 when `folder` overlaps the system and the override is off. */
function assertSeparate(folder, label = "the folder") {

    if (overlapAllowed()) return;

    const overlap = systemOverlap(folder);

    if (!overlap) return;

    throw Object.assign(
        new Error(
            `${label} ${describeOverlap(folder, overlap)}. Keep projects apart from the system ` +
            "so the agent cannot change its own code, approvals or secrets; choose another folder, " +
            "or set ALLOW_SYSTEM_WORKSPACE=true to develop Structured AI with itself."
        ),
        { status: 400, code: "SYSTEM_FOLDER", overlap }
    );
}


module.exports = {
    RUNTIME_ROOT,
    assertSeparate,
    defaultWorkspace,
    describeOverlap,
    overlapAllowed,
    systemOverlap
};
