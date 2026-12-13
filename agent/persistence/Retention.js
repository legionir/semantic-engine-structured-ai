"use strict";

/*
|--------------------------------------------------------------------------
| Retention (plan D3)
|--------------------------------------------------------------------------
|
| What the agent writes per day or per run is bounded:
|
|   eventstore/<day>.jsonl     older than EVENTSTORE_RETENTION_DAYS
|   usage/<day>.jsonl          older than USAGE_RETENTION_DAYS
|   journal/<day>/             older than JOURNAL_RETENTION_DAYS
|   <workspace>/upload_tmp/*   attachments older than 24 hours
|   run snapshots (git refs)   beyond the newest RUN_SNAPSHOT_MAX runs
|
| 0 keeps that kind forever. The console runs a sweep over the default
| root and every registered project when it starts and then once a day;
| `now` is injectable so the test drives it with a fake clock.
|--------------------------------------------------------------------------
*/

const fs = require("fs");
const path = require("path");

const settings = require("../config");
const DataRootModule = require("./DataRoot");
const BestEffort = require("../runtime/BestEffort");
const boundary = require("../context/WorkspaceBoundary");

/* a day, in milliseconds: the upload age limit and the sweep interval */
const dayMs = () => 24 * 60 * 60 * 1000;
const DAY_PATTERN = /^(\d{4}-\d{2}-\d{2})(\.jsonl)?$/;


/* The oldest day key (YYYY-MM-DD, UTC) still kept, or null for "keep all" */
function cutoffDay(days, now) {

    if (!(days > 0)) return null;
    return new Date(now - days * dayMs()).toISOString().slice(0, 10);
}


/* Removes the dated entries of `dir` older than `days`; returns their names */
function sweepDays(dir, days, now, { directories }) {

    const cutoff = cutoffDay(days, now);
    if (!cutoff) return [];

    let entries;
    try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (error) {
        if (error.code === "ENOENT") return [];
        throw error;
    }

    const removed = [];

    for (const entry of entries) {

        const match = DAY_PATTERN.exec(entry.name);
        if (!match || match[1] >= cutoff) continue;
        if (directories ? !entry.isDirectory() || match[2] : !entry.isFile() || !match[2]) continue;

        fs.rmSync(path.join(dir, entry.name), { recursive: directories, force: true });
        removed.push(entry.name);
    }

    return removed;
}


/* Attachments the console uploaded more than a day ago; .gitignore stays */
function sweepUploads(root, now = Date.now()) {

    let entries;
    try {
        entries = fs.readdirSync(boundary.projectPath(root, "upload_tmp"), { withFileTypes: true });
    } catch {
        return [];
    }

    const removed = [];

    for (const entry of entries) {

        if (!entry.isFile() || entry.name === ".gitignore") continue;

        try {
            const full = boundary.projectPath(root, path.join("upload_tmp", entry.name));
            /* vanished, redirected, or locked: leave it alone */
            const stat = fs.lstatSync(full, { throwIfNoEntry: false });
            if (stat?.isFile() && now - stat.mtimeMs > dayMs() && BestEffort.removeFile(full)) {
                removed.push(entry.name);
            }
        } catch {
            continue; /* no longer a safe project path */
        }
    }

    return removed;
}


/* Keeps the newest RUN_SNAPSHOT_MAX runs' snapshot refs of a git workspace */
async function pruneSnapshots(workspaceRoot, max = settings.get("RUN_SNAPSHOT_MAX")) {

    const RunSnapshots = require("../runtime/RunSnapshots");

    if (!(max > 0) || !workspaceRoot || !RunSnapshots.enabled()) return [];

    let runs;
    try {
        runs = await RunSnapshots.list(workspaceRoot, { limit: Number.MAX_SAFE_INTEGER });
    } catch {
        return []; /* not a git repository */
    }

    const removed = [];

    for (const run of runs.slice(max)) {
        await RunSnapshots.remove(workspaceRoot, run.run_id);
        removed.push(run.run_id);
    }

    return removed;
}


/* One project: { dataRoot, workspaceRoot } → what was removed */
async function sweepProject({ dataRoot, workspaceRoot }, { now = Date.now() } = {}) {

    const report = { eventstore: [], usage: [], journal: [], uploads: [], snapshots: [] };

    if (dataRoot) {
        report.eventstore = sweepDays(path.join(dataRoot, "eventstore"), settings.get("EVENTSTORE_RETENTION_DAYS"), now, { directories: false });
        report.usage = sweepDays(path.join(dataRoot, "usage"), settings.get("USAGE_RETENTION_DAYS"), now, { directories: false });
        report.journal = sweepDays(path.join(dataRoot, "journal"), settings.get("JOURNAL_RETENTION_DAYS"), now, { directories: true });
    }

    if (workspaceRoot) {
        report.uploads = sweepUploads(workspaceRoot, now);
        report.snapshots = await pruneSnapshots(workspaceRoot);
    }

    return report;
}


/* Every known project once; failures are logged, never thrown */
async function sweepAll(targets, { now = Date.now(), log = null } = {}) {

    const totals = { eventstore: 0, usage: 0, journal: 0, uploads: 0, snapshots: 0 };
    const seen = new Set();

    for (const target of targets) {

        const key = `${target.dataRoot}|${target.workspaceRoot}`;
        if (seen.has(key)) continue;
        seen.add(key);

        try {
            const report = await sweepProject(target, { now });
            for (const kind of Object.keys(totals)) totals[kind] += report[kind].length;
        } catch (error) {
            if (log) log.warn("retention", `could not sweep ${target.dataRoot || target.workspaceRoot}: ${error.message}`);
        }
    }

    if (log && Object.values(totals).some(Boolean)) {
        log.info("retention", "old data removed", totals);
    }

    return totals;
}


/* Sweeps now and every `intervalMs` (a day); returns { stop, done } */
function start(targets, { log = null, intervalMs = dayMs(), clock = Date } = {}) {

    const run = () => sweepAll(typeof targets === "function" ? targets() : targets, { now: clock.now(), log });

    const done = Promise.resolve().then(run).catch(require("../runtime/LogStore").logs.failed("retention", "retention sweep failed"));
    const timer = setInterval(() => { run().catch(require("../runtime/LogStore").logs.failed("retention", "retention sweep failed")); }, intervalMs);
    if (typeof timer.unref === "function") timer.unref();

    return { done, stop: () => clearInterval(timer) };
}


/* The default workspace and every registered project */
function knownTargets(defaultWorkspaceRoot) {

    const DataRoot = DataRootModule;
    const targets = [{ dataRoot: DataRoot.defaultDataRoot(), workspaceRoot: defaultWorkspaceRoot }];

    try {
        const { registry, createProjectContext } = require("../projects");
        for (const record of registry().list()) {
            const context = createProjectContext(record);
            targets.push({ dataRoot: context.dataRoot, workspaceRoot: context.workspaceRoot });
        }
    } catch {
        /* no registry yet: the default root only */
    }

    return targets;
}


module.exports = {
    sweepUploads,
    pruneSnapshots,
    sweepProject,
    start,
    knownTargets
};
