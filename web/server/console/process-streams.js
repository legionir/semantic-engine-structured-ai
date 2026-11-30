"use strict";

/*
|--------------------------------------------------------------------------
| Background processes in the console
|--------------------------------------------------------------------------
|
| The processes the agent started with process_start, for the operator:
| the list (running first, then the most recently finished), one
| process's output live over SSE (a snapshot of what is buffered, then
| each chunk, then its exit), input typed into it and a signal sent to
| its whole process group. Output and command lines are masked like every
| other operator view; the routes that use this need the admin token.
|
|   snapshot  { type, process, chunks: [{stream, text}] }
|   output    { type, stream, data }
|   exit      { type, process }
|--------------------------------------------------------------------------
*/

const ProcessManager = require("../../../agent/tools/process/ProcessManager");
const ProcessOutputBus = require("../../../agent/tools/process/ProcessOutputBus");
const { maskText } = require("../../../agent/events/EventRedactor");
const { SseHub } = require("../SseHub");

const SIGNALS = Object.freeze(["SIGINT", "SIGTERM", "SIGKILL"]);


function fail(status, message) {
    return Object.assign(new Error(message), { status });
}


class ProcessStreams {

    constructor({ sessions = ProcessManager.SESSIONS, activeRunIds = () => new Set(), onLog = () => {}, graceMs = 2000, finishedShown = 20 } = {}) {

        this.sessions = sessions;
        this.activeRunIds = activeRunIds;
        this.onLog = onLog;
        this.graceMs = graceMs;
        this.finishedShown = finishedShown;
        this.hub = new SseHub();
        this.watched = new WeakSet();

        this.forward = output => this.hub.broadcast(
            { type: "output", stream: output.stream, data: output.text },
            (event, client) => (client.processId === output.process_id ? event : null)
        );
        ProcessOutputBus.on(ProcessOutputBus.outputEvent, this.forward);
    }


    describe(session, active = this.activeRunIds()) {

        return {
            id: session.id,
            pid: session.pid ?? null,
            command: maskText(String(session.command || "")).slice(0, 2000),
            cwd: session.cwd || null,
            project_id: session.project_id || null,
            run_id: session.run_id || null,
            run_active: Boolean(session.run_id && active.has(session.run_id)),
            interactive: session.child?.interactive === true,
            status: session.status,
            exit_code: session.exit_code ?? null,
            signal: session.signal ?? null,
            started_at: session.started_at || null,
            finished_at: session.finished_at || null,
            dropped_chunks: session.dropped_chunks || 0,
            accepts_input: session.status === "running" && this.writable(session)
        };
    }


    /* running ones first (oldest first), then the latest finished */
    list() {

        const active = this.activeRunIds();
        const all = [...this.sessions.values()];
        const running = all.filter(session => session.status === "running")
            .sort((a, b) => (a.started_at || 0) - (b.started_at || 0));
        const finished = all.filter(session => session.status !== "running")
            .sort((a, b) => (b.finished_at || b.started_at || 0) - (a.finished_at || a.started_at || 0))
            .slice(0, this.finishedShown);

        return [...running, ...finished].map(session => this.describe(session, active));
    }


    get(id) {

        const session = typeof id === "string" ? this.sessions.get(id) : null;

        if (!session) throw fail(404, `Unknown process: ${id}`);

        return session;
    }


    /* the exit reaches every stream of the process, once */
    watchExit(session) {

        const child = session.child;

        if (this.watched.has(session) || !child || typeof child.once !== "function") return;

        this.watched.add(session);
        child.once("close", () => setImmediate(() => this.hub.broadcast(
            { type: "exit", process: this.describe(session) },
            (event, client) => (client.processId === session.id ? event : null)
        )));
    }


    attach(id, req, res) {

        const session = this.get(id);

        if (session.status === "running") this.watchExit(session);

        this.hub.attach(req, res, { res, processId: session.id }, {
            type: "snapshot",
            process: this.describe(session),
            chunks: (session.output || []).map(chunk => ({ stream: chunk.stream, text: maskText(String(chunk.text)) }))
        });
    }


    writable(session) {

        const stdin = session.child?.stdin;

        return Boolean(stdin && !stdin.destroyed && !stdin.writableEnded && !session.stdin_error);
    }


    /* `line` adds the Enter the process expects: \r on a PTY, \n on a pipe */
    write(id, data, { line = false } = {}) {

        const session = this.get(id);

        if (typeof data !== "string" || data.length > 64 * 1024 || (!line && data === "")) {
            throw fail(400, "data must be a string of at most 65536 characters");
        }
        if (session.status !== "running") throw fail(409, "The process is not running.");
        if (!this.writable(session)) {
            throw fail(409, `The process no longer accepts input${session.stdin_error ? ` (${session.stdin_error})` : ""}.`);
        }

        const payload = line ? `${data}${session.child.interactive ? "\r" : "\n"}` : data;

        try {
            session.child.stdin.write(payload);
        } catch (error) {
            session.stdin_error = error.code || error.message;
            throw fail(409, `Could not write to the process: ${error.message}`);
        }

        this.onLog("info", `input sent to ${session.id}`, { process_id: session.id, bytes: Buffer.byteLength(payload, "utf8") });

        return { ok: true, id: session.id, bytes: Buffer.byteLength(payload, "utf8") };
    }


    /*
    | SIGINT is Ctrl+C (typed into a PTY, where the terminal turns it into the
    | signal for the foreground program). SIGTERM is a stop that becomes
    | SIGKILL when the process is still running after the grace period.
    */
    signal(id, name) {

        const session = this.get(id);

        if (!SIGNALS.includes(name)) throw fail(400, `signal must be one of ${SIGNALS.join(", ")}`);
        if (session.status !== "running") return { ok: true, id: session.id, status: session.status, already_stopped: true };

        this.watchExit(session);
        this.onLog("info", `${name} sent to ${session.id} from the console`, { process_id: session.id, pid: session.pid, signal: name });

        if (name === "SIGINT" && session.child.interactive && this.writable(session)) {
            session.child.stdin.write("\u0003");
        } else {
            ProcessManager.killTree(session.child, name);
        }

        if (name === "SIGTERM") {
            const timer = setTimeout(() => {
                if (session.status === "running") ProcessManager.killTree(session.child, "SIGKILL");
            }, this.graceMs);
            timer.unref?.();
        }

        return { ok: true, id: session.id, status: "signalled", signal: name };
    }


    close() {

        ProcessOutputBus.removeListener(ProcessOutputBus.outputEvent, this.forward);
        this.hub.close();
    }
}


module.exports = { ProcessStreams, SIGNALS };
