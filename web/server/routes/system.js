"use strict";

/*
|--------------------------------------------------------------------------
| System routes (roadmap P1-07)
|--------------------------------------------------------------------------
|
|   GET  /api/system                       CPU, memory, disk, runs, the
|                                          background processes, warnings
|   POST /api/system/processes/:id/stop    stop one background process
|   GET  /api/system/processes             running and recently finished
|   GET  /api/system/processes/:id/stream  SSE: buffered output, output, exit
|   POST /api/system/processes/:id/input   {data, line?} typed into it
|   POST /api/system/processes/:id/signal  {signal} SIGINT | SIGTERM | SIGKILL
|
| A process command line can carry anything the agent typed, so both
| routes need the admin token and the answer is masked like every other
| operator view. Called in order by ServerImplementation.
*/

const { sendJson } = require("../Response");
const { readBody } = require("../RequestBody");
const SystemResources = require("../../../agent/runtime/SystemResources");
const { maskDeep } = require("../../../agent/events/EventRedactor");


async function jsonBody(req) {

    try {
        const body = await readBody(req, { maxBytes: 128 * 1024 });
        return body && typeof body === "object" && !Array.isArray(body) ? body : {};
    } catch (error) {
        throw Object.assign(new Error(error.message), { status: /too large/.test(error.message) ? 413 : 400 });
    }
}


/* the Processes view: list, live output, input and signals */
async function processRoutes(shared, request) {

    const { pathname, req, res } = request;
    const streams = shared.processStreams;

    if (!streams) return false;

    if (pathname === "/api/system/processes") {
        if (req.method === "GET") sendJson(res, 200, { processes: streams.list() });
        else sendJson(res, 405, { error: "method not allowed" });
        return true;
    }

    const match = /^\/api\/system\/processes\/([^/]+)\/(stream|input|signal)$/.exec(pathname);

    if (!match) return false;

    const id = decodeURIComponent(match[1]);
    const action = match[2];

    try {

        if (action === "stream" && req.method === "GET") {
            streams.attach(id, req, res);
        } else if (action === "input" && req.method === "POST") {
            const body = await jsonBody(req);
            sendJson(res, 200, streams.write(id, body.data, { line: body.line === true }));
        } else if (action === "signal" && req.method === "POST") {
            const body = await jsonBody(req);
            sendJson(res, 200, streams.signal(id, body.signal));
        } else {
            sendJson(res, 405, { error: "method not allowed" });
        }

    } catch (error) {
        sendJson(res, error.status || 500, { error: error.message });
    }

    return true;
}


module.exports = async function SystemRoutes(shared, request) {

    const { pathname, req, res } = request;

    if (pathname !== "/api/system" && !pathname.startsWith("/api/system/")) {
        return false;
    }

    if (request.requireAdmin()) return true;

    if (pathname === "/api/system" && req.method === "GET") {

        sendJson(res, 200, maskDeep(SystemResources.snapshot()));
        return true;
    }

    if (await processRoutes(shared, request)) return true;

    const stop = /^\/api\/system\/processes\/([^/]+)\/stop$/.exec(pathname);

    if (stop && req.method === "POST") {

        const ProcessManager = require("../../../agent/tools/process/ProcessManager");
        const id = decodeURIComponent(stop[1]);
        const session = ProcessManager.SESSIONS.get(id);

        if (!session) {
            sendJson(res, 404, { error: `Unknown process: ${id}` });
            return true;
        }

        if (session.status !== "running") {
            sendJson(res, 200, { ok: true, id, status: session.status, already_stopped: true });
            return true;
        }

        ProcessManager.killTree(session.child, "SIGKILL");

        sendJson(res, 200, { ok: true, id, status: "stopping" });
        return true;
    }

    sendJson(res, 404, { error: "not found" });
    return true;
};
