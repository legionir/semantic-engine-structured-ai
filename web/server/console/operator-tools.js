"use strict";

/*
| The console's operator tools: the application log (and its live SSE
| feed), the system terminals and the workspace root the file manager and
| terminals start from. Reads `runtime` from `shared`; returns what the
| logs, terminal and files route groups use, plus their shutdown. It also
| sweeps orphaned background processes and runs the resource monitor.
| `terminalOptions` (createServer's `terminal` option) reaches
| TerminalSessions, so tests can supply a pty module or shell.
*/

const core = require("../../../agent");
const path = require("path");

const { SseHub } = require("../SseHub");
const { logs } = core.LogStore;
const events = core.events;
const { WORKSPACE_ROOT } = core.WorkspaceBoundary;
const { TerminalSessions } = require("./terminal-sessions");
const { ProcessStreams } = require("./process-streams");


module.exports = function createOperatorTools(shared, terminalOptions = {}) {

    const { runtime } = shared;

    logs.attachToBus(events.bus);

    /*
    | P1-07: what a runtime killed hard left running is stopped now, and
    | low memory or disk is reported once when it starts and once when it
    | clears.
    */
    if (runtime.settings.get("PROCESS_ORPHAN_SWEEP") === true) {

        try {

            const swept = core.ProcessLedger.sweep();

            if (swept.stopped.length > 0 || swept.skipped.length > 0) {

                events.emit("process:orphans", {
                    stopped: swept.stopped.map(entry => ({ pid: entry.pid, command: entry.command, project_id: entry.project_id })),
                    skipped: swept.skipped.map(entry => ({ pid: entry.pid, command: entry.command, reason: entry.reason }))
                });
            }

        } catch (error) {
            /* a data home that cannot be read is not fatal */
            core.LogStore.logs.warn("process", `the orphan process sweep could not read the data home: ${error && error.message}`); /* plan D9 */
        }
    }

    const resourceMonitor =
        core.SystemResources.startMonitor(
            (type, payload) => events.emit(type, payload)
        );

    const workspaceRoot = () => {
        try {
            const context = typeof runtime.createRuntimeContext === "function" ? runtime.createRuntimeContext() : null;
            const root = context && context.runtime && context.runtime.workspace_root;
            return typeof root === "string" && root ? path.resolve(root) : WORKSPACE_ROOT;
        } catch {
            return WORKSPACE_ROOT;
        }
    };

    /*
    | The folder a console tool (files, terminal, checks) works in: the
    | project's files when projectId names a registered project, the
    | workspace's default project otherwise. Registry records keep it in
    | rootPath; a project context calls it workspaceRoot.
    */
    const projectRoot = projectId => {
        if (projectId === undefined || projectId === null || projectId === "") return workspaceRoot();
        if (typeof projectId !== "string" || projectId.length > 200) {
            throw Object.assign(new Error("projectId must be a string"), { status: 400 });
        }
        let record = null;
        try {
            record = runtime.projects.registry().get(projectId);
        } catch {
            record = null;
        }
        const root = record && (record.rootPath || record.workspaceRoot);
        if (typeof root !== "string" || root === "") {
            throw Object.assign(new Error(`Unknown project: ${projectId}`), { status: 404 });
        }
        return root;
    };

    /* plan D3: old event store days, journal days, uploads and snapshots
       are removed now and once a day */
    const retention = core.Retention;
    const retentionSweep = retention.start(() => retention.knownTargets(workspaceRoot()), { log: logs });

    const logHub = new SseHub();
    const forwardEntry = entry => logHub.broadcast({ type: "entry", entry });
    const forwardCleared = through => logHub.broadcast({ type: "cleared", through, summary: logs.summary() });
    logs.on("entry", forwardEntry);
    logs.on("cleared", forwardCleared);

    const terminals = new TerminalSessions({
        ...terminalOptions,
        cwd: workspaceRoot(),
        maxSessions: () => Number(runtime.settings.get("CONSOLE_TERMINAL_MAX_SESSIONS")) || 4,
        scrollbackChars: () => Number(runtime.settings.get("CONSOLE_TERMINAL_SCROLLBACK_CHARS")) || 256 * 1024,
        onLog: (level, message, details) => logs.record(level, "terminal", message, details)
    });

    /* the agent's background processes, watched and steered from the console */
    const processStreams = new ProcessStreams({
        activeRunIds: () => {
            try {
                const { runManager } = core.RunManager;
                return new Set(runManager.activeRuns().map(run => run.runId || run.id));
            } catch {
                return new Set();
            }
        },
        onLog: (level, message, details) => logs.record(level, "process", message, details)
    });

    function closeOperatorTools() {
        processStreams.close();
        resourceMonitor.stop();
        retentionSweep.stop();
        logs.removeListener("entry", forwardEntry);
        logs.removeListener("cleared", forwardCleared);
        logHub.close();
        terminals.shutdown();
    }

    return {
        closeOperatorTools,
        logHub,
        logs,
        processStreams,
        projectRoot,
        resourceMonitor,
        terminals,
        workspaceRoot
    };
};
