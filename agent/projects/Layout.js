"use strict";

/*
|--------------------------------------------------------------------------
| Folder layout
|--------------------------------------------------------------------------
|
| One folder, STRUCTURED_AI_ROOT, holds everything Structured AI keeps
| that is not its code. By default it sits beside the install folder:
|
|   <install>/                       the code (this checkout)
|   <install>/../structured-temp/    STRUCTURED_AI_ROOT
|     .system/                       settings, secrets, project registry,
|                                    logs, MCP and skills (the data home)
|     <workspace>/                   STRUCTURED_AI_WORKSPACE, "main"
|       widgets/                     the home page's widgets
|       shared/                      optional: files several projects use
|       projects/
|         default/                   where a conversation without a
|           agent/                   project works; the agent's state
|           files/                   (sessions, memory, journal...) beside
|         <project>/                 the files it works on, never inside
|           agent/                   them, so no file tool or command can
|           files/                   rewrite it
|
| A relative STRUCTURED_AI_ROOT is taken from the install folder, not
| from wherever the command was typed. The workspace is chosen at start;
| another one is another restart.
|
| STRUCTURED_AI_DATA_HOME, PROJECTS_ROOT and WORKSPACE_ROOT (or -w) still
| replace their part of this layout when set; they are for tests,
| containers and the one-shot CLI, not needed otherwise.
|--------------------------------------------------------------------------
*/

const fs = require("fs");
const path = require("path");
const settings = require("../config");

const INSTALL_ROOT = path.resolve(__dirname, "..", "..");
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;


function setting(key) {

    return String(settings.get(key) || "").trim();
}


function real(target) {

    try {
        return fs.realpathSync.native ? fs.realpathSync.native(target) : fs.realpathSync(target);
    } catch {
        return path.resolve(target);
    }
}


function same(a, b) {

    const fold = value => (process.platform === "win32" || process.platform === "darwin" ? value.toLowerCase() : value);
    return fold(real(a)) === fold(real(b));
}


function root() {

    return path.resolve(INSTALL_ROOT, setting("STRUCTURED_AI_ROOT") || path.join("..", "structured-temp"));
}


/* a folder name: letters, digits, . _ -, not starting with a dot */
function validName(value) {

    return typeof value === "string" && NAME.test(value) && value !== "." && value !== "..";
}


function workspaceName() {

    const name = setting("STRUCTURED_AI_WORKSPACE") || "main";

    if (!validName(name)) {
        throw new Error(`STRUCTURED_AI_WORKSPACE must be a folder name (letters, digits, . _ -), not ${JSON.stringify(name)}`);
    }

    return name;
}


function systemDir() {

    return path.join(root(), ".system");
}


function workspaceDir() {

    return path.join(root(), workspaceName());
}


function widgetsDir() {

    return path.join(workspaceDir(), "widgets");
}


function sharedDir() {

    return path.join(workspaceDir(), "shared");
}


/* PROJECTS_ROOT when set, else <workspace>/projects */
function projectsDir() {

    const configured = setting("PROJECTS_ROOT");
    return configured ? path.resolve(configured) : path.join(workspaceDir(), "projects");
}


function projectDir(folder) {

    if (!validName(folder)) {
        throw Object.assign(new Error(`A project folder is a name (letters, digits, . _ -), not ${JSON.stringify(folder)}`), { status: 400 });
    }

    return path.join(projectsDir(), folder);
}


/* { dir, files, agent } of one project folder */
function project(folder) {

    const dir = projectDir(folder);
    return { dir, files: path.join(dir, "files"), agent: path.join(dir, "agent") };
}


function defaultProject() {

    return project("default");
}


/*
| The project folder name when `rootPath` is <projects>/<name>/files,
| otherwise null (a folder given with -w, or registered before the layout).
*/
function folderOf(rootPath) {

    if (typeof rootPath !== "string" || rootPath === "") return null;

    const files = path.resolve(rootPath);
    const dir = path.dirname(files);

    if (path.basename(files) !== "files" || !same(path.dirname(dir), projectsDir())) return null;

    return validName(path.basename(dir)) ? path.basename(dir) : null;
}


/* <projects>/<name>/agent for a project laid out as above, otherwise null */
function agentDirFor(rootPath) {

    const folder = folderOf(rootPath);
    return folder ? project(folder).agent : null;
}


/*
| The files folder a project registered from the console uses: a folder
| name, <projects>/<name> or <projects>/<name>/files. Anything else is
| outside the workspace and refused.
*/
function projectFilesFor({ folder, rootPath } = {}) {

    if (typeof folder === "string" && folder.trim() !== "") return project(folder.trim()).files;

    if (typeof rootPath !== "string" || rootPath.trim() === "") {
        throw Object.assign(new Error("A project needs a folder name."), { status: 400 });
    }

    /* a bare name is a folder name */
    if (validName(rootPath.trim())) return project(rootPath.trim()).files;

    const resolved = path.resolve(rootPath.trim());

    if (same(path.dirname(resolved), projectsDir())) return project(path.basename(resolved)).files;
    if (folderOf(resolved)) return resolved;

    throw Object.assign(new Error(
        `Projects live in the workspace: ${projectsDir()}${path.sep}<name>. ` +
        "Give the project a folder name there (move an existing folder into <name>" + path.sep + "files first)."
    ), { status: 400 });
}


/* what the console's bottom bar names: the workspace when the agent works in one of its projects, else the folder it was given */
function workspaceFor(workspaceRoot) {

    return folderOf(workspaceRoot) ? path.dirname(projectsDir()) : workspaceRoot || null;
}


/* what doctor and the console show */
function describe() {

    return {
        root: root(),
        system: systemDir(),
        workspace: workspaceName(),
        workspace_dir: workspaceDir(),
        projects: projectsDir(),
        widgets: widgetsDir(),
        shared: sharedDir(),
        default_project: defaultProject().files
    };
}


module.exports = {
    INSTALL_ROOT,
    root,
    systemDir,
    workspaceName,
    widgetsDir,
    projectsDir,
    project,
    defaultProject,
    folderOf,
    agentDirFor,
    projectFilesFor,
    workspaceFor,
    describe
};
