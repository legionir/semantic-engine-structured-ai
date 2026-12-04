"use strict";

const { spawn } = require("child_process");

const settings = require("../../config");

const SandboxProvider = require("./SandboxProvider");
const PtySession = require("./PtySession");
const ProcessOutputBus = require("./ProcessOutputBus");
const EventRedactor = require("../../events/EventRedactor");
const BestEffort = require("../../runtime/BestEffort");


/*
|--------------------------------------------------------------------------
| Process Sessions
|--------------------------------------------------------------------------
|
| terminal_exec runs a command to completion. process_start keeps a
| session alive so an agent can read incremental output, send input, and
| terminate it. Both are bound to the workspace root.
|--------------------------------------------------------------------------
*/

const SESSIONS = new Map();

let sessionCounter = 0;


function nextSessionId() {

    sessionCounter++;

    return `process_${sessionCounter}`;
}


function resolveCwd(ctx, inputCwd) {

    return inputCwd
        ? ctx.resolvePath(
            inputCwd,
            {
                mustExist: true
            }
        )
        : ctx.root;
}


function assertProcessExecutionEnabled() {

    if (settings.get("PROCESS_SANDBOX_MODE") === "deny") {
        throw new Error(
            "Process execution is disabled because no OS sandbox is configured. Select bwrap on Linux, or configure a Docker/Podman sandbox; test mode is only for the repository test harness."
        );
    }
}


/*
| Killing the shell leaves its children running, so a timed out
| "npm test" can keep a whole tree of processes alive. The child is
| therefore started in its own process group, and the group is what
| gets signalled.
*/

const ProcessLedger = require("./ProcessLedger");

const USE_PROCESS_GROUPS =
    process.platform !== "win32";


function spawnInGroup(ctx, command, cwd, options = {}) {

    const sandboxOptions = {
        mode: settings.get("PROCESS_SANDBOX_MODE"),
        ctx,
        command,
        cwd,
        platform: process.platform,
        shell: defaultShell(),
        detached: USE_PROCESS_GROUPS,
        image: settings.get("PROCESS_SANDBOX_IMAGE"),
        network: settings.get("PROCESS_SANDBOX_NETWORK"),
        cpus: settings.get("PROCESS_SANDBOX_CPUS"),
        memoryMb: settings.get("PROCESS_SANDBOX_MEMORY_MB"),
        pidsLimit: settings.get("PROCESS_SANDBOX_PIDS_LIMIT"),
        tmpMb: settings.get("PROCESS_SANDBOX_TMP_MB")
    };

    if (options.interactive === true) {
        return PtySession.spawnTerminal({
            ...sandboxOptions,
            cols: options.cols,
            rows: options.rows
        });
    }

    return SandboxProvider.spawnInSandbox(sandboxOptions);
}


function killTree(child, signal, options = {}) {

    if (!child || child.exitCode !== null) {
        return;
    }

    const platform = options.platform || process.platform;
    const spawnImpl = options.spawnImpl || spawn;
    const killImpl = options.killImpl || ((pid, killSignal) => process.kill(pid, killSignal));

    const killDirectly = () => {

        /* the process is already gone */
        BestEffort.kill(child, signal);
    };

    /* a kill or spawn that throws reports null so the caller falls through */
    const attempt = fn => {
        try {
            return fn();
        } catch {
            return null;
        }
    };

    if (platform !== "win32") {

        /* the group is already gone: fall through to the direct kill */
        if (attempt(() => killImpl(-child.pid, signal)) !== null) {
            return;
        }
    }

    if (platform === "win32") {

        /* fall through to the direct kill */
        const killer = attempt(() => spawnImpl(
            "taskkill",
            ["/pid", String(child.pid), "/T", "/F"],
            {
                windowsHide: true,
                stdio: "ignore"
            }
        ));

        if (killer && typeof killer.once === "function") {

            let fallbackUsed = false;
            const fallback = () => {
                if (!fallbackUsed) {
                    fallbackUsed = true;
                    killDirectly();
                }
            };

            /* A missing/failing taskkill must not leave the direct child
               alive, and its asynchronous spawn error must be observed. */
            killer.once("error", fallback);
            killer.once("close", code => {
                if (code !== 0) {
                    fallback();
                }
            });

            return;
        }
    }

    killDirectly();
}


function defaultShell() {

    if (process.platform === "win32") {
        return process.env.COMSPEC || "cmd.exe";
    }

    return process.env.SHELL || "/bin/sh";
}


function appendOutput(session, stream, chunk) {

    session.output.push({
        stream,

        text: chunk,

        at: Date.now()
    });

    session.buffered_chars += chunk.length;

    ProcessOutputBus.emit(ProcessOutputBus.outputEvent, {
        process_id: session.id,
        run_id: session.run_id || null,
        project_id: session.project_id || null,
        stream,
        /* whole, masked: the console's process view shows every byte;
           the conversation's event stream shortens it itself */
        text: EventRedactor.maskText(String(chunk)),
        at: Date.now()
    });

    while (
        session.buffered_chars > settings.get("MAX_PROCESS_BUFFER_CHARS") &&
        session.output.length > 1
    ) {

        const removed =
            session.output.shift();

        session.buffered_chars -= removed.text.length;

        session.dropped_chunks++;

        /* The read cursor is an index into `output`: dropping the oldest
           chunk shifts every index down by one. Without this the cursor
           pointed past unread chunks and the next read silently skipped
           them (audit REL-024). Clamped so it never goes negative. */
        if (session.read_cursor > 0) {
            session.read_cursor--;
        }
    }
}


function requireSession(processId, ctx) {

    const session =
        SESSIONS.get(processId);

    /* A session another project owns is invisible here: from the
       caller's side it simply does not exist. */
    if (
        !session ||
        (
            ctx &&
            ctx.scoped &&
            session.project_id !== ctx.projectId
        )
    ) {

        throw new Error(
            `Unknown process: ${processId}`
        );
    }

    return session;
}


function registerSession(session) {

    SESSIONS.set(session.id, session);

    /* P1-07: written down, so a runtime killed hard does not leave it orphaned */
    if (session.status === "running" && Number.isInteger(session.pid)) {

        ProcessLedger.record(session, { group: USE_PROCESS_GROUPS });

        if (session.child && typeof session.child.once === "function") {
            session.child.once("close", () => ProcessLedger.forget(session));
        }
    }

    return session;
}


function shutdownAll() {

    for (const session of SESSIONS.values()) {

        if (session.status === "running") {

            killTree(session.child, "SIGKILL");
        }
    }
}


module.exports = {
    SESSIONS,
    nextSessionId,
    resolveCwd,
    assertProcessExecutionEnabled,
    spawnInGroup,
    killTree,
    defaultShell,
    appendOutput,
    requireSession,
    registerSession,
    shutdownAll,
    USE_PROCESS_GROUPS
};
