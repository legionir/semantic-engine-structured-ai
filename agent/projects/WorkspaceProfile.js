const fs = require("fs");
const AtomicFile = require("../persistence/AtomicFile");
const path = require("path");

const settings = require("../config");
const { BY_KEY } = require("../config/SettingsSchema");
const { parse: scopedValue } = require("../config/ScopedSettings");

const { WORKSPACE_ROOT } = require("../context/WorkspaceBoundary");

const WorkspaceTrust = require("./WorkspaceTrust");
const Layout = require("./Layout");
const { logs } = require("../runtime/LogStore");


/*
|--------------------------------------------------------------------------
| Project File
|--------------------------------------------------------------------------
|
| A workspace is opened again and again, and everything tuned during the
| last visit used to live only in the process that was tuned. The
| project file is the memory of the workspace itself:
|
|   .agent/project.json   settings and declarative hook policy this project
|                         overrides, and when it was last opened
|
| Only values the operator actually changed are written, so the file
| stays a diff against the defaults rather than a copy of them: a new
| default in a later version still reaches an old project.
|
| Project files cannot supply or receive operator-only settings,
| including secrets, even when the repository is trusted.
|--------------------------------------------------------------------------
*/

const PROJECT_VERSION = "1";

/*
|--------------------------------------------------------------------------|
| Settings Overlay (EXECUTION_PLAN Phase 8, گام ۲)                          |
|--------------------------------------------------------------------------|
|
| Priority chain, most specific last (each layer overrides the previous):
|
|   global settings  <-  project file  <-  run override
|
| A project ADDITIONALLY has two file layers with the same relation:
|
|   <workspace>/.agent/project.json        the legacy floor - always read
|   <dataHome>/projects/<id>/project.json  the central cap - read and
|                                          WRITTEN when the project is a
|                                          registered one and the run is
|                                          modular
|
| Reads merge floor-with-cap (cap wins per key); new writes land in the
| central file so the workspace file stays a legacy compatibility layer,
| exactly as Decision 21 fixes it. In legacy mode, or for projects the
| registry does not know, every read and write is the historical one.
|
|--------------------------------------------------------------------------
*/


/* The project the boot opened, if any: writes flow to its layer. */
let openedProjectId = null;
let openedWorkspaceRoot = null;


function centralProjectPath(projectId) {

    if (!projectId) {
        return null;
    }

    try {

        const {
            registry,
            createProjectContext
        } = require("../projects");

        const record = registry().get(projectId);

        return path.join(
            createProjectContext(record).dataRoot,
            "project.json"
        );

    } catch {

        /* an id the registry does not know has no central layer */
        return null;
    }
}


/* The two physical layers of the overlay for a project id. `workspaceRoot`
   names the project's OWN workspace; when the caller does not know it, the
   registry record for `projectId` supplies it (SA-F-007). Only when there is
   no own root — the null default project, or an id the registry does not
   know — does the process workspace stand in (the pre-F-015 behaviour, kept
   for the legacy single-project flow). Reading the process workspace's file
   for EVERY project was audit F-015. */
function overlayFor(projectId, workspaceRoot) {

    const root =
        workspaceRoot || projectWorkspaceRoot(projectId);

    return {
        workspaceFile:
            root
                ? path.join(Layout.agentDirFor(root) || path.join(root, ".agent"), "project.json")
                : projectPath(),
        centralFile: centralProjectPath(projectId)
    };
}


/*
| SA-F-007 — the workspace layer of a project is that PROJECT's own root,
| not whichever workspace the process happens to have. The registry record
| is the only authority on the root; an id it does not know (and the null
| default project) resolves to the process workspace, exactly as before.
| Reading the central cap was already project-aware; this makes the floor
| layer project-aware too, so openProject(A) can never apply B's settings.
*/
function projectWorkspaceRoot(projectId) {

    if (!projectId) {
        return null;
    }

    try {

        const { registry } = require("../projects");

        const rootPath = registry().get(projectId).rootPath;

        return typeof rootPath === "string" && rootPath !== "" ? rootPath : null;

    } catch {

        /* an id the registry does not know has no own workspace layer */
        return null;
    }
}


const maxProjectBytes = 1024 * 1024;
const readFlags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0);

function readBoundedProjectFile(file) {
    if (!file) return null;
    let fd;
    try {
        if (!fs.lstatSync(file).isFile()) return null;
        fd = fs.openSync(file, readFlags);
        const info = fs.fstatSync(fd);
        if (!info.isFile() || info.size > maxProjectBytes) return null;
        const bytes = Buffer.alloc(info.size + 1);
        let length = 0;
        while (length < bytes.length) {
            const count = fs.readSync(fd, bytes, length, bytes.length - length, length);
            if (!count) break;
            length += count;
        }
        if (length !== info.size) return null;
        return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, length)));
    } catch {
        /* Missing, malformed or too large profiles never stop a run. */
        return null;
    } finally {
        if (fd !== undefined) fs.closeSync(fd);
    }
}


function readProjectFile(file) {
    if (!file || !fs.existsSync(file)) return null;
    try { return JSON.parse(fs.readFileSync(file, "utf8")); }
    catch { return null; } // Keep the existing legacy profile read behavior.
}


function agentDirectory() {

    /* a project of the workspace keeps it beside its files (Layout.js) */
    return Layout.agentDirFor(WORKSPACE_ROOT) || path.join(WORKSPACE_ROOT, ".agent");
}


function projectPath() {

    return path.join(agentDirectory(), "project.json");
}


function emptyProject() {

    return {
        version: PROJECT_VERSION,
        name: path.basename(WORKSPACE_ROOT),
        created_at: null,
        last_opened_at: null,
        opened: 0,
        settings: {},
        hooks: null
    };
}


function normaliseProject(parsed) {

    const project = emptyProject();

    if (!parsed || typeof parsed !== "object") {
        return project;
    }

    return {
        ...project,
        ...parsed,

        settings:
            parsed.settings && typeof parsed.settings === "object"
                ? parsed.settings
                : {}
    };
}


function loadProject() {

    return normaliseProject(
        readProjectFile(projectPath())
    );
}


/*
| P0-1 — every project file is workspace input: the workspace layer sits
| in a repository, and the central layer starts life as a copy of it
| (ProjectMigration). Security settings are therefore never taken from
| either layer, and switches that make repository code run only from a
| workspace the operator trusted (see WorkspaceTrust).
*/
function overlayRoot(projectId, workspaceRoot) {

    return workspaceRoot || projectWorkspaceRoot(projectId) || WORKSPACE_ROOT;
}


function isWorkspaceTrusted(projectId, workspaceRoot) {

    try {

        return WorkspaceTrust.isTrusted(overlayRoot(projectId, workspaceRoot));

    } catch {

        /* an unreadable trust store trusts nothing */
        return false;
    }
}


function screenSettings(values, trusted) {

    return WorkspaceTrust.filterProjectSettings(values, { trusted });
}


function withoutLocked(values) {

    const kept = {};

    for (const [key, value] of Object.entries(values || {})) {

        if (!WorkspaceTrust.isLocked(key)) {
            Object.defineProperty(kept, key, { value, enumerable: true, configurable: true, writable: true });
        }
    }

    return kept;
}


/* The effective project carries what was refused, and the settings as
   the files state them, without either reaching JSON.stringify. */
function screened(project, rawSettings, trusted) {

    const { allowed, blocked } = screenSettings(rawSettings, trusted);

    project.settings = allowed;

    Object.defineProperty(project, "blocked", {
        value: blocked,
        enumerable: false,
        configurable: true,
        writable: true
    });

    Object.defineProperty(project, "rawSettings", {
        value: { ...(rawSettings || {}) },
        enumerable: false,
        configurable: true,
        writable: true
    });

    Object.defineProperty(project, "trusted", {
        value: trusted,
        enumerable: false,
        configurable: true,
        writable: true
    });

    return project;
}


/* The overlay read: legacy floor with the central cap merged on top.
   Without a central layer this is exactly loadProject(), minus the
   settings a project file may not change (P0-1). */
function loadOverlay(projectId, workspaceRoot, { bounded = false } = {}) {

    const { workspaceFile, centralFile } = overlayFor(projectId, workspaceRoot);

    const trusted = isWorkspaceTrusted(projectId, workspaceRoot);

    const read = bounded ? readBoundedProjectFile : readProjectFile;
    const floor = normaliseProject(read(workspaceFile));
    const capRaw = read(centralFile);

    /* No central file: the floor is the answer. (Spreading a normalised
       EMPTY cap over the floor used to overwrite the floor's own fields,
       hooks included, with the empty defaults.) */
    if (!capRaw || typeof capRaw !== "object") {

        return screened(floor, floor.settings, trusted);
    }

    const cap = normaliseProject(capRaw);

    /* only what the central file actually says wins over the floor */
    const stated = {};

    for (const key of Object.keys(cap)) {

        if (Object.prototype.hasOwnProperty.call(capRaw, key)) {
            stated[key] = cap[key];
        }
    }

    return screened(
        {
            ...floor,
            ...stated
        },
        {
            ...floor.settings,
            ...cap.settings
        },
        trusted
    );
}


function saveProject(project, target) {

    const file = target || projectPath();

    fs.mkdirSync(path.dirname(file), { recursive: true });

    AtomicFile.writeFile(
        file,
        `${JSON.stringify(project, null, 2)}\n`,
        "utf8"
    );

    return project;
}


/*
| A flag typed on this command line belongs to this run, not to the
| project: --quiet once should not make a workspace quiet for ever. The
| entry point declares those keys and they are applied but never saved.
*/

const SESSION_ONLY = new Set();


function sessionOnly(keys) {

    for (const key of keys) {
        SESSION_ONLY.add(key);
    }

    return [...SESSION_ONLY];
}


/*
| Everything the operator changed, as a diff against the defaults.
*/

function currentOverrides() {

    const saved = {};

    for (const setting of settings.all()) {

        if (setting.source !== "override" || setting.fixed) {
            continue;
        }

        if (SESSION_ONLY.has(setting.key)) {
            continue;
        }

        /* An allowed legacy proxy representation can be copied only when
           it does not contain a masked credential. The publish step still
           refuses this operator-only key. */
        if (setting.secret || (setting.format === "proxy-url" && setting.value !== settings.get(setting.key))) continue;
        saved[setting.key] = setting.value;
    }

    return saved;
}


function persist(projectId = openedProjectId, patch, sourceTarget) {
    if (settings.get("PROJECT_FILE_ENABLED") !== true) return null;

    const { workspaceFile, centralFile } = overlayFor(projectId);
    const target = centralFile || workspaceFile;
    if (sourceTarget && sourceTarget !== target) return null;
    const project = loadOverlay(projectId);
    const kept = withoutLocked(project.rawSettings);
    if (patch) {
        for (const [key, value] of patch) {
            if (value === undefined) delete kept[key];
            else kept[key] = value;
        }
    } else {
        // Explicit legacy save: preserve the current profile and mirror
        // eligible Global values. Do not read the ambient value as Global.
        Object.assign(kept, withoutLocked(currentOverrides()));
    }
    project.settings = kept;
    project.updated_at = new Date().toISOString();
    return saveProject(project, target);
}

/* The old Console writes Global first and mirrors the changed tuning into
   the one opened workspace. Capture the target and the change together so
   a later project switch cannot move a pending write to another file. */
let watching = false;
const pending = new Map();

function watch() {
    if (watching) return false;
    watching = true;
    settings.bus.on("change", change => {
        try { mirrorChange(change); }
        catch { logs.warn("settings", "Could not prepare the legacy project settings mirror. The Global change remains saved."); }
    });
    return true;
}


function mirrorChange({ key, value, reset, scope }) {
    if (scope === "project" || !BY_KEY.has(key) || SESSION_ONLY.has(key) || WorkspaceTrust.isLocked(key)) return;
    const typed = reset ? undefined : scopedValue(key, value);
    if (!reset && typed === undefined) return;
    const projectId = openedProjectId;
    const { workspaceFile, centralFile } = overlayFor(projectId);
    const file = centralFile || workspaceFile;
    const earlier = pending.get(file);
    if (earlier) clearTimeout(earlier.timer);
    const patch = earlier?.patch ?? new Map();
    patch.set(key, typed);
    const timer = setTimeout(() => {
        pending.delete(file);
        try { persist(projectId, patch, file); }
        catch { logs.warn("settings", "Could not write the legacy project settings mirror. The Global change remains saved."); }
    }, 200);
    timer.unref();
    pending.set(file, { timer, patch });
}


function openProject(projectId) {

    /* The id may arrive as the CLI's --project value or as an options
       object from a programmatic caller ({ project: "id" } /
       { projectId: "id" }); positional-null keeps the legacy shape. */
    if (projectId && typeof projectId === "object") {
        projectId = projectId.projectId ?? projectId.project ?? null;
    }

    openedProjectId = projectId || null;
    openedWorkspaceRoot = overlayRoot(openedProjectId);

    const { workspaceFile, centralFile } =
        overlayFor(openedProjectId);

    const project = loadOverlay(openedProjectId);

    const applied = [];
    const skipped = [];
    const blocked = (project.blocked || []).map(({ key, reason }) => ({ key: BY_KEY.has(key) ? key : "(unknown key)", reason }));
    const values = new Map();
    if (settings.get("PROJECT_FILE_ENABLED") === true) {
        for (const [key, raw] of Object.entries(project.settings || {})) {
            const value = scopedValue(key, raw);
            if (value === undefined) {
                skipped.push({ key: BY_KEY.has(key) ? key : "(unknown key)", reason: "unsupported or invalid setting" });
                continue;
            }
            values.set(key, value);
            applied.push(key);
        }
    }
    settings.useOpenedProject(values);

    const stamp = new Date().toISOString();

    project.created_at = project.created_at || stamp;
    project.last_opened_at = stamp;
    project.opened = (project.opened || 0) + 1;

    if (settings.get("PROJECT_FILE_ENABLED") === true) {

        /* Recording the visit must not rewrite what the files say: the
           workspace file keeps its settings exactly as the repository
           has them; the central file drops security settings, which a
           migrated copy of a repository file may carry (P0-1). */
        saveProject(
            {
                ...project,
                settings: centralFile
                    ? withoutLocked(project.rawSettings)
                    : { ...(project.rawSettings || {}) }
            },
            centralFile || workspaceFile
        );
    }

    if (settings.get("PROJECT_FILE_ENABLED") === true) {

        watch();
    }

    return {
        path: workspaceFile,
        ...(centralFile ? { overlay_path: centralFile } : {}),
        project,
        applied,
        skipped,
        blocked,
        trusted: project.trusted === true,
        workspace_root: overlayRoot(openedProjectId)
    };
}


function withProjectConfiguration(project, fn) {
    if (!project?.projectId || !project.workspaceRoot || settings.get("PROJECT_FILE_ENABLED") !== true) {
        return settings.withProjectSettings({}, fn);
    }
    const isOpened = openedWorkspaceRoot === project.workspaceRoot && (!openedProjectId || openedProjectId === project.projectId);
    if (isOpened) return settings.withProjectSettings(null, fn);
    const profile = loadOverlay(project.projectId, project.workspaceRoot, { bounded: true });
    return settings.withProjectSettings(profile.settings, fn);
}


module.exports = {
    PROJECT_VERSION,
    projectPath,
    emptyProject,
    loadProject,
    saveProject,
    currentOverrides,
    sessionOnly,
    persist,
    watch,
    openProject,

    /* Phase 8 گام ۲ overlay surface */
    overlayFor,
    loadOverlay,
    withProjectConfiguration,
    isWorkspaceTrusted,
    /* P0-1 workspace trust */
    WorkspaceTrust
};
