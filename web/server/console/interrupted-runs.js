"use strict";

/*
|--------------------------------------------------------------------------
| Interrupted conversations (roadmap P1-06)
|--------------------------------------------------------------------------
|
| A run lives in the server, not in the browser: closing the tab never
| stopped it. A restart did, and silently: the conversation came back as
| whatever was saved last. Now:
|
|   - turns are checkpointed while they run (turn-checkpoint.js), so a
|     session still marked "running" when the console starts was cut off;
|   - on start, every such session (the default workspace's and each
|     registered project's) is marked "interrupted" and listed here;
|   - Continue loads the conversation back, with the history the run had
|     built (its tool calls and their results), into the conversation it
|     belongs to and starts a turn that tells the agent what happened and
|     to carry on; Dismiss just marks it as stopped.
|
| Part of the console server's closure (ServerImplementation): created
| after the task runner, whose startTask a continued turn goes through.
*/

const core = require("../../../agent");
const path = require("path");

const { resumeTask } = core.SessionResume;
const BestEffort = core.BestEffort;


module.exports = function createInterruptedRuns(shared) {

    const {
        activateSession,
        readSessionReplay,
        conversations,
        runtime,
        state
    } = shared;

    /* id → { id, project_id, root, title, task, interrupted_at, updated_at } */
    const interrupted = new Map();


    /* where sessions are kept: the default workspace, then each project's data root */
    function sessionRoots() {

        const roots = [{ projectId: null, root: undefined }];

        let projects = [];

        try {
            projects = runtime.projects.registry().list();
        } catch {
            projects = [];
        }

        for (const project of projects) {

            try {

                const context = runtime.resolveRunProjectContext({ projectId: project.id });

                if (context && context.dataRoot) {
                    roots.push({ projectId: project.id, root: context.dataRoot });
                }

            } catch {
                /* a project whose root is gone has no sessions to recover */
            }
        }

        const seen = new Set();

        return roots.filter(item => {

            let directory;

            try {
                directory = path.resolve(runtime.sessions.sessionsDirectory(item.root));
            } catch {
                return false;
            }

            if (seen.has(directory)) {
                return false;
            }

            seen.add(directory);
            return true;
        });
    }


    function tryLockForScan(root) {
        try {
            return core.RunLock.acquire(root, { owner: "server" });
        } catch (error) {
            if (error.code !== "RUN_LOCKED") core.LogStore.logs.warn("sessions", `could not lock interrupted sessions: ${error.message}`);
            return null;
        }
    }


    function acquireResumeLocks(roots) {
        try {
            return core.RunLock.acquireRoots(roots, { owner: "server" });
        } catch (error) {
            if (error.code === "RUN_LOCKED") {
                throw failure("The conversation storage is locked. Wait for the owner, or ask the operator to verify all runtimes sharing the data root are stopped before clearing a leftover run.lock.", 409);
            }
            throw error;
        }
    }


    function scan() {

        if (runtime.settings.get("SESSIONS_ENABLED") !== true) {
            return [];
        }

        const found = [];

        for (const { projectId, root } of sessionRoots()) {

            let listed = [];

            try {
                listed = runtime.sessions.listSessions(root);
            } catch {
                listed = [];
            }

            for (const summary of listed) {

                if (summary.status !== "running" && summary.status !== "interrupted") {
                    continue;
                }

                const session = runtime.sessions.loadSession(summary.id, root);

                if (!session) {
                    continue;
                }

                if (session.status === "running") {
                    const release = tryLockForScan(root || runtime.sessions.defaultRoot());
                    if (release) {
                        try {
                            // A different process may have finished since the index was read.
                            const current = runtime.sessions.loadSession(summary.id, root);
                            if (current?.status !== "running") continue;
                            current.status = "interrupted";
                            current.interrupted_at = new Date().toISOString();
                            runtime.sessions.saveSession(current, root);
                            session.interrupted_at = current.interrupted_at;
                        } catch (error) {
                            core.LogStore.logs.warn("sessions", `could not save an interrupted session: ${error.message}`);
                        } finally {
                            release();
                        }
                    }
                }

                const entry = {
                    id: session.id,
                    project_id: session.project_id || projectId || null,
                    background_root: root ? projectId : null,
                    root,
                    title: session.title || runtime.sessions.titleFrom(session),
                    task: session.task || null,
                    interrupted_at: session.interrupted_at || session.updated_at,
                    updated_at: session.updated_at,
                    messages: session.messages.length
                };

                interrupted.set(entry.id, entry);
                found.push(entry);
            }
        }

        if (found.length > 0) {

            runtime.events.emit("session:interrupted", {
                sessions: found.map(entry => ({ id: entry.id, project_id: entry.project_id, title: entry.title }))
            });
        }

        return found;
    }


    function view(entry) {

        const { root, ...rest } = entry;

        void root;

        return rest;
    }


    function list(allow = () => true) {

        return [...interrupted.values()]
            .filter(entry => allow(entry.project_id))
            .map(view);
    }


    function get(id) {

        const entry = interrupted.get(id);

        return entry ? view(entry) : null;
    }


    function failure(message, status) {

        return Object.assign(new Error(message), { status });
    }


    /*
    | Loads the conversation where its next turn will run and starts that
    | turn. A session saved by the foreground goes back to the foreground;
    | one saved by a project's background conversation goes back there.
    */
    async function resume(id, options = {}) {

        const entry = interrupted.get(id);

        if (!entry) {
            throw failure(`no interrupted conversation ${id}`, 404);
        }

        const projectId = entry.project_id;
        const session = runtime.sessions.loadSession(entry.id, entry.root);

        if (!session) {
            interrupted.delete(id);
            throw failure(`the conversation ${id} is no longer stored`, 404);
        }

        if (projectId && conversations.busy(projectId)) {
            throw failure(`project ${projectId} already has a run in progress; continue when it is done`, 409);
        }

        const task = resumeTask(session, options.message);

        /* the default workspace's conversation goes back to the foreground;
           a project's to that project's own conversation, wherever it was saved */
        const toForeground = !projectId;
        const replay = toForeground && readSessionReplay ? await readSessionReplay(session, entry.root) : session.events;

        let admitted = false;
        let release = () => {};
        const runOptions = {
            ...(projectId ? { projectId } : {}),
            kind: "resume",
            projectAccess: options.projectAccess || session.project_access ||
                (Object.hasOwn(session, "project_access") ? null : core.RunProjectAccess.restrict(projectId))
        };
        runOptions.prepareAdmission = () => {
            const scheduler = runtime.runScheduler;
            const admission = scheduler?.admit?.(projectId);
            if (admission?.decision === "reject") throw failure("run queue is full", 429);
            try {
                const project = runtime.resolveRunProjectContext(projectId ? { projectId } : {});
                const storageRoot = entry.root || runtime.sessions.defaultRoot();
                release = acquireResumeLocks([project?.dataRoot || storageRoot, storageRoot]);
                const current = runtime.sessions.loadSession(entry.id, entry.root);
                if (!current || !core.SessionResume.wasCutOff(current.status) || current.updated_at !== session.updated_at) {
                    throw failure(`the conversation ${id} changed; refresh the list before continuing`, 409);
                }
                if (toForeground ? !activateSession(current, entry.root, replay) : !conversations.openSession(projectId, current)) {
                    throw failure(`the conversation ${id} could not be opened`, toForeground ? 404 : 409);
                }
            } catch (error) {
                release();
                scheduler?.releaseAdmission?.(projectId, admission?.ticket);
                throw error;
            }
            runOptions.schedulerTicket = admission?.ticket;
            interrupted.delete(id);
            admitted = true;
        };

        const started = shared.startTask(task, runOptions).finally(() => release());
        BestEffort.observed(started);
        // startTask admits synchronously before handing the run to the engine.
        if (!admitted) await started;

        return {
            ok: true,
            id: entry.id,
            project_id: projectId,
            where: toForeground ? "foreground" : "background"
        };
    }


    function dismiss(id) {

        const entry = interrupted.get(id);

        if (!entry) {
            throw failure(`no interrupted conversation ${id}`, 404);
        }

        const release = acquireResumeLocks([entry.root || runtime.sessions.defaultRoot()]);
        try {
            const session = runtime.sessions.loadSession(entry.id, entry.root);
            if (session && core.SessionResume.wasCutOff(session.status)) {
                session.status = "cancelled";
                runtime.sessions.saveSession(session, entry.root);
            }
            interrupted.delete(id);
        } finally {
            release();
        }

        return { ok: true, id: entry.id };
    }


    scan();


    return {
        interrupted: {
            dismiss,
            get,
            list,
            resume,
            scan
        }
    };
};
