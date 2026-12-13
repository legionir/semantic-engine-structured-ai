const { runGit } = require("../tools/git/SafeGit");
const nodePath = require("path");

const settings = require("../config");
const childEnvironment = require("../tools/process/ChildEnvironment");
const { WORKSPACE_ROOT } = require("../context/WorkspaceBoundary");
const Scope = require("./RunScope");

/*
|--------------------------------------------------------------------------
| Telemetry
|--------------------------------------------------------------------------
|
| Besides call counts, telemetry owns the run's file provenance. Files named
| by filesystem mutation tools are exact evidence. A Git status snapshot adds
| paths that became dirty through other mechanisms. Commands make tracking
| conservative because they can rewrite an already-dirty path without changing
| its status; an automatic commit refuses when that ambiguity matters.
|--------------------------------------------------------------------------
*/

const STATE = {
    started_at: Date.now(),
    total_calls: 0,
    total_failures: 0,
    per_tool: new Map(),
    recent: [],
    changed_files: new Set(),
    baseline_git: null,
    change_tracking_complete: true
};


/*
| The workspace a piece of provenance belongs to. Every run bucket remembers
| the root of ITS project; anything without one falls back to the active
| project's root and, outside any project, to the process workspace (the
| default project). Using the process WORKSPACE_ROOT for every project made
| absolute paths of a project rooted elsewhere disappear and compared every
| project's changes with the wrong Git repository (audit F-017).
*/
function activeProjectRoot() {

    try {

        const { effectiveProject } = require("./ProjectOverride");

        const project = effectiveProject();

        return (project && (project.workspaceRoot || project.rootPath)) || WORKSPACE_ROOT;

    } catch {

        return WORKSPACE_ROOT;
    }
}


function normalisePath(value, root = WORKSPACE_ROOT) {

    if (typeof value !== "string") {
        return null;
    }

    const absolute =
        nodePath.isAbsolute(value)
            ? nodePath.relative(root, value)
            : value;

    const path = nodePath.posix.normalize(absolute.replace(/\\/g, "/"))
        .replace(/^\.\//, "")
        .trim();

    if (
        path === "" ||
        path === "." ||
        path === ".." ||
        path.startsWith("../")
    ) {
        return null;
    }

    return path;
}


/*
| `git status` without blocking the event loop: telemetry runs inside the
| server beside other runs and the console's event streams, and a
| synchronous status froze every one of them for as long as git took.
*/
async function gitStatusMap(root = WORKSPACE_ROOT) {

    try {

        const { stdout: output } =
            await runGit(
                ["status", "--porcelain=v1", "-z", "--untracked-files=all"],
                {
                    cwd: root,
                    env: childEnvironment.build({ GIT_TERMINAL_PROMPT: "0" }),
                    encoding: "utf8",
                    timeout: settings.get("GIT_TIMEOUT_MS"),
                    /* the 1 MiB default overflows on a workspace with many
                       untracked files, and the change list came back empty */
                    maxBuffer: 64 * 1024 * 1024,
                    windowsHide: true
                }
            );

        const records = String(output || "").split("\0").filter(Boolean);
        const status = new Map();

        for (let index = 0; index < records.length; index++) {

            const record = records[index];
            const code = record.slice(0, 2);
            const first = normalisePath(record.slice(3), root);

            if (first) {
                status.set(first, code);
            }

            if (/^[RC]/.test(code) && records[index + 1]) {

                const second = normalisePath(records[++index], root);

                if (second) {
                    status.set(second, code);
                }
            }
        }

        return status;

    } catch {
        return null;
    }
}


/* the baseline status is read in the background; anything that compares
   with it, and every tool of the run, waits for it first */
function captureBaseline(target, root) {

    target.baseline_git = null;
    target.baseline_ready = gitStatusMap(root).then(status => {
        target.baseline_git = status;
    });

    return target.baseline_ready;
}


function provenanceFor(bucket, root, projectId) {
    root = nodePath.resolve(root || bucket.root || activeProjectRoot());
    const owner = projectId || null;
    if (!bucket.root) bucket.root = root;
    // reset(runId, root) can reserve a baseline before a project ID is known.
    const provisional = JSON.stringify([root, null]);
    const key = JSON.stringify([root, owner]);
    if (!bucket.provenance.has(key) && owner && bucket.provenance.has(provisional)) {
        bucket.provenance.set(key, bucket.provenance.get(provisional));
        bucket.provenance.delete(provisional);
        if (bucket.primary === provisional) bucket.primary = key;
    }
    if (!bucket.provenance.has(key)) {
        const target = { root, changed_files: new Set(), change_tracking_complete: true };
        bucket.provenance.set(key, target);
        if (!bucket.primary) bucket.primary = key;
        captureBaseline(target, root);
    }
    return bucket.provenance.get(key);
}


function provenanceView(runId, root, projectId) {
    if (!runId) return STATE;
    const bucket = RUN_BUCKETS.get(runId);
    if (!bucket) return null;
    if (!root) return bucket.provenance.get(bucket.primary);
    root = nodePath.resolve(root);
    return bucket.provenance.get(JSON.stringify([root, projectId || null])) ||
        bucket.provenance.get(JSON.stringify([root, null])) || null;
}


function baselineReady(runId, root, projectId) {
    const target = runId
        ? provenanceFor(bucketFor(runId), root, projectId)
        : STATE;
    return target.baseline_ready || Promise.resolve();
}


function rememberChangedPath(value, target = STATE) {

    const path = normalisePath(value, target.root || WORKSPACE_ROOT);

    if (path) {
        target.changed_files.add(path);
    }
}


function recordMutation(name, args, target = STATE) {

    if (name === "fs_move") {
        rememberChangedPath(args?.source, target);
        rememberChangedPath(args?.destination, target);
        return;
    }

    if (["fs_write", "fs_edit", "fs_mkdir", "fs_delete"].includes(name)) {
        rememberChangedPath(args?.path, target);
        return;
    }

    if (["terminal_exec", "process_start", "process_write"].includes(name)) {
        target.change_tracking_complete = false;
    }
}


/*
| Per-run buckets (EXECUTION_PLAN Phase 4): in modular mode every run's
| calls are tallied under its run id in ADDITION to the process-wide
| counters. A concurrent run therefore neither reads nor wipes another
| run's tally, while the legacy surfaces below keep their exact shapes
| and semantics for single-run callers.
*/

const RUN_BUCKETS = new Map();


function bucketFor(runId) {

    let bucket = RUN_BUCKETS.get(runId);

    if (!bucket) {

        bucket = {
            /* set from the first call / reset of the run: its project's workspace */
            root: null,
            total_calls: 0,
            total_failures: 0,
            per_tool: new Map(),
            recent: [],
            provenance: new Map(),
            primary: null
        };

        RUN_BUCKETS.set(runId, bucket);

        /* Stats buckets are small, but a long-lived process should not
           hold a retired run's tally forever; bound the history the same
           way the RunManager does. */
        while (
            RUN_BUCKETS.size >
            settings.get("RUN_HISTORY_LIMIT")
        ) {

            RUN_BUCKETS.delete(
                RUN_BUCKETS.keys().next().value
            );
        }
    }

    return bucket;

}


function record({
    name,
    success,
    durationMs,
    agent,
    error,
    run_id = Scope.currentRunId(), /* plan D7: the emitting run's bucket */
    project_id,
    project_root,
    arguments: args
}) {

    STATE.total_calls++;

    if (!success) {
        STATE.total_failures++;
    }

    const stats =
        STATE.per_tool.get(name) || {
            calls: 0,
            failures: 0,
            total_ms: 0,
            max_ms: 0
        };

    stats.calls++;
    stats.total_ms += durationMs;
    stats.max_ms = Math.max(stats.max_ms, durationMs);

    if (!success) {
        stats.failures++;
    } else {
        recordMutation(name, args || {}, STATE);
    }

    STATE.per_tool.set(name, stats);

    STATE.recent.push({
        tool: name,
        agent: agent || "main_agent",
        success,
        duration_ms: durationMs,
        at: new Date().toISOString(),
        error: error || null
    });

    while (STATE.recent.length > settings.get("MAX_RECENT_TOOL_CALLS")) {
        STATE.recent.shift();
    }

    if (run_id) {

        const bucket = bucketFor(run_id);

        bucket.total_calls++;

        if (!success) {
            bucket.total_failures++;
        }

        const scopedStats =
            bucket.per_tool.get(name) || {
                calls: 0,
                failures: 0,
                total_ms: 0,
                max_ms: 0
            };

        scopedStats.calls++;
        scopedStats.total_ms += durationMs;
        scopedStats.max_ms = Math.max(scopedStats.max_ms, durationMs);

        if (!success) {
            scopedStats.failures++;
        }

        bucket.per_tool.set(name, scopedStats);

        const target = provenanceFor(bucket, project_root, project_id);
        // A command may have changed files even when it reports failure.
        if (success || ["terminal_exec", "process_start", "process_write"].includes(name)) {
            recordMutation(name, args || {}, target);
        }

        /* Additive run/project attribution on scoped entries; the
           process-wide recent list above keeps its historical shape. */
        bucket.recent.push({
            tool: name,
            agent: agent || "main_agent",
            success,
            duration_ms: durationMs,
            at: new Date().toISOString(),
            error: error || null,
            run_id,
            ...(project_id ? { project_id } : {})
        });

        while (
            bucket.recent.length >
            settings.get("MAX_RECENT_TOOL_CALLS")
        ) {
            bucket.recent.shift();
        }
    }
}


function projectPaths(paths) {
    return [...paths].filter(file => file !== ".agent" && !file.startsWith(".agent/")).sort();
}


async function changedFiles(runId = Scope.currentRunId(), root, projectId) {
    const target = provenanceView(runId, root, projectId);
    if (!target) return [];
    await target.baseline_ready;
    const changed = new Set(target.changed_files);
    if (target.baseline_git) {
        const current = await gitStatusMap(target.root || activeProjectRoot());
        if (!current) target.change_tracking_complete = false;
        for (const [file, code] of current || []) {
            if (target.baseline_git.get(file) !== code) changed.add(file);
        }
    }
    return projectPaths(changed);
}


function ownedFiles(runId, root, projectId) {
    const target = provenanceView(runId, root, projectId);
    return target ? projectPaths(target.changed_files) : [];
}


async function dirtyFiles(runId) {
    const target = provenanceView(runId);
    return projectPaths((await gitStatusMap(target?.root || activeProjectRoot()))?.keys() || []);
}


function changeTrackingComplete(runId = Scope.currentRunId(), root, projectId) {
    const target = provenanceView(runId, root, projectId);
    return Boolean(target?.baseline_git && target.change_tracking_complete);
}


/* what the server is carrying (roadmap P1-07): SystemResources.figures */
const systemFigures = () => require("./SystemResources").figures();


/* plan D7: a run (or a project's tool context) sees only its own figures;
   only a call outside any run or project gets the process's */
async function runtimeStats(args, context) {
    const runId = (context && context.runId) || Scope.currentRunId();
    const view = (runId && bucketFor(runId)) || (context && context.scoped ? bucketFor(`scope:${context.projectId}`) : STATE);
    const perTool =
        [...view.per_tool.entries()]
            .map(
                ([name, stats]) => ({
                    tool: name,
                    calls: stats.calls,
                    failures: stats.failures,
                    average_ms: Math.round(stats.total_ms / stats.calls),
                    max_ms: stats.max_ms
                })
            )
            .sort((a, b) => b.calls - a.calls);

    const result = {
        uptime_ms: Date.now() - STATE.started_at,
        total_calls: view.total_calls,
        total_failures: view.total_failures,
        files_changed: await changedFiles(view === STATE ? null : runId, context?.root, context?.projectId),
        file_tracking_complete: changeTrackingComplete(view === STATE ? null : runId, context?.root, context?.projectId),
        tools: perTool,
        system: systemFigures()
    };

    if (args && args.include_recent !== false) {

        const limit =
            Number.isInteger(args.recent_limit)
                ? args.recent_limit
                : 10;

        result.recent_calls = view.recent.slice(-limit);
    }

    return result;
}


/* reset() with no argument is the historical process-wide reset; with a
   run id only that run's bucket is dropped, so concurrent modular runs
   never clear each other's tallies. */
function reset(runId, root) {

    if (runId) {
        RUN_BUCKETS.delete(runId);
        const bucket = bucketFor(runId);
        return provenanceFor(bucket, root, Scope.currentProjectId()).baseline_ready;
    }

    STATE.started_at = Date.now();
    STATE.total_calls = 0;
    STATE.total_failures = 0;
    STATE.per_tool.clear();
    STATE.recent.length = 0;
    STATE.changed_files.clear();
    STATE.change_tracking_complete = true;
    return captureBaseline(STATE);
}


/* With a run id, the tools that specific run executed; without one, the
   historical process-wide view. */
function executedToolNames(runId) {
    if (runId) {
        const bucket = RUN_BUCKETS.get(runId);

        return bucket ? [...bucket.per_tool.keys()] : [];
    }

    return [...STATE.per_tool.keys()];
}


module.exports = {
    runtime_stats: runtimeStats,
    executedToolNames,
    changedFiles,
    ownedFiles,
    dirtyFiles,
    baselineReady,
    changeTrackingComplete,
    record,
    reset,

    _gitStatusMap: gitStatusMap,
    _buckets: RUN_BUCKETS
};
