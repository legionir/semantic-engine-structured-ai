const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const { WORKSPACE_ROOT } = require("../context/WorkspaceBoundary");
const Layout = require("../projects/Layout");
const BestEffort = require("../runtime/BestEffort");


/*
|--------------------------------------------------------------------------|
| Project Data Root Resolution                                             |
|--------------------------------------------------------------------------|
|
| EXECUTION_PLAN, Phase 8 گام ۱: one resolver answers "where does THIS
| piece of persisted state live", so memory/plan/sessions/archive/
| journal/eventstore implement the rule in exactly one place. A registered
| project resolves to <dataHome>/projects/<id>; the synthetic default
| resolves to <dataHome>/workspaces/<folder>-<hash> (plan S5: the agent's
| own state no longer lives in the workspace, where a command or a file
| tool could rewrite it). State an older version left in
| <workspace>/.agent is copied over once, the first time the new root is
| needed, and never deleted. Event stores derive registered routing from
| project_id; an unknown or synthetic id stays on the default data root.
|
|--------------------------------------------------------------------------
*/

const SCAFFOLD_DIRS = [
    "sessions",
    "archive",
    "journal",
    "eventstore",
    "searches",
    "processes",
    "logs",
    "discussion"
];

/* Roots whose central layout has already been materialised this
   process (mkdir is idempotent; the set just avoids redundant stats). */
const ensuredRoots = new Set();


/* where an older version kept the default project's state */
function legacyDataRoot(workspaceRoot = WORKSPACE_ROOT) {

    return path.join(workspaceRoot, ".agent");

}


const migratedRoots = new Set();


/* <dataHome>/workspaces/<folder>-<hash of the real path> */
function defaultDataRootFor(workspaceRoot = WORKSPACE_ROOT) {
    /* the default project of the workspace layout: <projects>/default/agent */
    const laidOut = Layout.agentDirFor(workspaceRoot);
    if (laidOut) return laidOut;

    /* not created yet: the resolved spelling */
    const real = BestEffort.realpath(path.resolve(workspaceRoot));

    const folder = (path.basename(real) || "root").replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 40);
    const hash = crypto.createHash("sha256").update(real).digest("hex").slice(0, 12);
    const root = path.join(require("../projects/ProjectStore").resolveDataHome(), "workspaces", `${folder}-${hash}`);

    migrateLegacyOnce(workspaceRoot, root);

    return root;
}


function migrateLegacyOnce(workspaceRoot, root) {

    if (migratedRoots.has(root)) {
        return;
    }

    const marker = path.join(root, ".legacy-migration-complete");
    if (fs.existsSync(marker) || !fs.existsSync(legacyDataRoot(workspaceRoot))) {
        migratedRoots.add(root);
        return;
    }

    /* Mark in progress to prevent a logging callback from re-entering. */
    migratedRoots.add(root);
    try {
        const report = require("../projects/ProjectMigration").migrateProject({ id: "default", rootPath: workspaceRoot, dataRoot: root });
        if (report.errors.length > 0) {
            throw new Error(report.errors.map(item => `${item.file || "migration"}: ${item.error}`).join("; "));
        }
        require("./AtomicFile").writeFile(marker, "1\n", { mode: 0o600, fsync: true, syncDir: true });
    } catch (error) {
        /* A later lookup can fill remaining gaps. The legacy files remain. */
        try {
            require("../runtime/LogStore").logs.warn("persistence", `could not copy the legacy .agent data to the central data root: ${error.message}`);
        } finally {
            migratedRoots.delete(root);
        }
    }
}


function defaultDataRoot() {

    return defaultDataRootFor(WORKSPACE_ROOT);

}


/* Internal marker retained for callers that need to document that
   project-aware routing is active. */
function fromProject(project) {

    if (
        !project ||
        typeof project !== "object" ||
        typeof project.dataRoot !== "string" ||
        project.dataRoot === ""
    ) {
        return null;
    }

    return project.dataRoot;

}


/* Accepts a ToolContext, an AgentRunContext, or any { project } /
   { projectContext } shape; returns null unless project persistence is
   modular AND a project context is actually present. */
function fromContext(raw) {

    if (!raw) {
        return null;
    }

    /* ToolContext / AgentRunContext expose .project directly; raw
       executeTool-shaped objects carry projectContext. */
    const project =

        raw.project ??
        raw.projectContext ??
        null;

    return fromProject(project);

}


/* The root of the run whose async scope we are in, or the default
   workspace data root. The runtime module is lazy to avoid a cycle. */
function currentRoot() {

    try {

        const runtime = require("../runtime");

        const overrideProject =
            typeof runtime.effectiveProject === "function"
                ? runtime.effectiveProject()
                : null;

        if (fromProject(overrideProject)) {
            return fromProject(overrideProject);
        }

        const run =
            runtime.runManager && typeof runtime.runManager.current === "function"
                ? runtime.runManager.current()
                : null;

        return (
            (run && fromProject(run.project)) ||
            defaultDataRoot()
        );

    } catch {

        return defaultDataRoot();

    }

}


/* Resolution order used by every store: explicit root string →
   explicit context → the in-scope run's project → default workspace root. */
function resolveRoot(explicit) {

    if (typeof explicit === "string" && explicit !== "") {
        return explicit;
    }

    return (
        fromContext(explicit) ||
        currentRoot()
    );

}


/* Registry-backed mapping for event envelopes: registered id → central
   root; synthetic or unknown id → null (caller uses the default root). */
function dataRootForProjectId(projectId) {

    if (!projectId) {
        return null;
    }

    try {

        const { registry, createProjectContext } = require("../projects");

        const record = registry().get(projectId);

        return createProjectContext(record).dataRoot;

    } catch {

        return null;

    }

}


/* Materialises the target layout for a project root. Filenames are
   created lazily by their stores; the scaffold guarantees the directory set. */
function ensureRoot(root) {

    if (!root || ensuredRoots.has(root)) {
        return;
    }

    fs.mkdirSync(root, { recursive: true });

    for (const dir of SCAFFOLD_DIRS) {
        fs.mkdirSync(path.join(root, dir), { recursive: true });
    }

    ensuredRoots.add(root);

}


module.exports = {
    SCAFFOLD_DIRS,
    defaultDataRoot,
    defaultDataRootFor,
    fromProject,
    fromContext,
    currentRoot,
    resolveRoot,
    dataRootForProjectId,
    ensureRoot
};
