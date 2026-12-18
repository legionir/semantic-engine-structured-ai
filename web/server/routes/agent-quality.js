"use strict";

/*
|--------------------------------------------------------------------------
| Task snapshots and review routes (roadmap P3-08, P3-09)
|--------------------------------------------------------------------------
|
|   GET  /api/snapshots?projectId=               runs with a snapshot,
|                                                 newest first
|   POST /api/snapshots/git-init                 create a git repository in
|                                                 the project root {projectId?}
|                                                 (UI-2.6; a workspace already
|                                                 inside one answers 409)
|   GET  /api/snapshots/:runId?projectId=        what that run changed
|                                                 (files with their line
|                                                 counts and review decision,
|                                                 and the patch)
|   POST /api/snapshots/:runId/revert            put back every file the run
|                                                 created, edited or deleted,
|                                                 or only `paths` (rejecting
|                                                 them) {projectId?, force?,
|                                                 paths?}
|   POST /api/snapshots/:runId/decision          accept files of the run, or
|                                                 make them pending again
|                                                 {projectId?, paths, decision}
|   POST /api/review                             one review {projectId?,
|                                                 target, ref?, base?,
|                                                 number?, focus?, post?}
|
| A workspace that is not a git repository is not an error for the two
| reads behind the Changes view (C3-5 / B3): GET /api/snapshots answers
| 200 {git:false, runs:[]} and GET /api/snapshots/:runId 200 {git:false,
| files:[]}, so the view shows a calm empty state. The writes (revert,
| decision) still answer 409 with code NOT_A_REPOSITORY and a sentence
| that says so. A revert that would
| overwrite a file changed again after the run answers 409 with the list
| (conflicts) unless force is set. Admin token only: a revert rewrites
| files and a review can read any of them. Called in order by
| ServerImplementation.
*/

const core = require("../../../agent");
const { readBody } = require("../RequestBody");
const { sendJson } = require("../Response");
const RunSnapshots = core.RunSnapshots;
const SnapshotGitInit = core.SnapshotGitInit;
const ReviewRunner = core.ReviewRunner;


function rootFor(shared, projectId) {

    return shared.projectRoot(projectId);
}


function snapshotRead(shared, url) {
    const projectId = url.searchParams.get("projectId");
    const recordedOnly = url.searchParams.has("recordedOnly");
    if (recordedOnly && (url.searchParams.getAll("recordedOnly").length !== 1 || url.searchParams.get("recordedOnly") !== "1" ||
        url.searchParams.getAll("projectId").length !== 1 || !/^[a-z0-9][a-z0-9._-]{0,127}$/i.test(projectId || ""))) {
        throw Object.assign(new Error("Recorded task changes require one exact project."), { status: 400 });
    }
    return { root: rootFor(shared, projectId), recordedOnly };
}

function reviewedPair(url, recordedOnly) {
    const before = url.searchParams.getAll("expected_before");
    const after = url.searchParams.getAll("expected_after");
    if (!before.length && !after.length) return undefined;
    const commit = value => typeof value === "string" && /^[a-f0-9]{40}(?:[a-f0-9]{24})?(?![\s\S])/.test(value);
    if (!recordedOnly || before.length !== 1 || after.length !== 1 || !commit(before[0]) || !commit(after[0]) || before[0].length !== after[0].length) {
        throw Object.assign(new Error("Recorded snapshot review requires one exact before and after commit in a named project."), { status: 400 });
    }
    return { before: before[0], after: after[0] };
}


/* C3-5 / B3: a folder without git is a state of the project, not a failure */
async function orNoGit(read, fallback) {

    try {
        return { git: true, ...await read() };
    } catch (error) {
        if (error.code !== "NOT_A_REPOSITORY") throw error;
        return { git: false, ...fallback };
    }
}


function statusOf(error) {

    if (error.status) return error.status;

    if (["NOT_A_REPOSITORY", "RUN_NOT_FINISHED", "SNAPSHOT_NOT_RECORDED", "SNAPSHOT_ROOT_REQUIRED", "SNAPSHOT_REVIEW_CHANGED"].includes(error.code)) return 409;

    if (error.code === "NO_SNAPSHOT") return 404;

    if (["INVALID_RUN", "INVALID_PHASE", "INVALID_PATH", "INVALID_DECISION"].includes(error.code)) return 400;

    return 500;
}


async function jsonBody(req) {

    const body = await readBody(req);

    if (!body || typeof body !== "object" || Array.isArray(body)) {
        throw Object.assign(new Error("request body must be a JSON object"), { status: 400 });
    }

    return body;
}


module.exports = async function AgentQualityRoutes(shared, request) {

    const { pathname, req, res, url } = request;

    const snapshots = pathname === "/api/snapshots" || pathname.startsWith("/api/snapshots/");
    const review = pathname === "/api/review";

    if (!snapshots && !review) {
        return false;
    }

    if (request.requireAdmin()) return true;

    try {

        if (pathname === "/api/snapshots" && req.method === "GET") {

            const { root, recordedOnly } = snapshotRead(shared, url);

            /* root travels with the answer so an empty list can say which
               folder was asked about (the dialog is per project) */
            sendJson(res, 200, {
                enabled: RunSnapshots.enabled(),
                ...(!recordedOnly ? { root } : {}),
                ...await orNoGit(async () => ({ runs: await RunSnapshots.list(root, { recordedOnly }) }), { runs: [] })
            });
            return true;
        }

        const revert = /^\/api\/snapshots\/([^/]+)\/revert$/.exec(pathname);

        if (revert && req.method === "POST") {

            const body = await jsonBody(req);
            const root = rootFor(shared, body.projectId);
            if (body.paths !== undefined && (!Array.isArray(body.paths) || body.paths.length === 0 || body.paths.some(item => typeof item !== "string"))) {
                sendJson(res, 400, { error: "paths must be a non-empty list of file paths", code: "INVALID_PATH" });
                return true;
            }

            const result = await RunSnapshots.revert(root, decodeURIComponent(revert[1]), {
                force: body.force === true,
                paths: body.paths || null
            });

            if (result.reverted) {
                shared.runtime.events.emit("run:snapshot", {
                    run_id: result.run_id,
                    project_id: body.projectId || null,
                    phase: "reverted",
                    restored: result.restored.length,
                    removed: result.removed.length
                });
            }

            sendJson(res, result.reverted ? 200 : 409, result.reverted ? result : {
                ...result,
                error: `${result.conflicts.length} file(s) changed again after the run; revert with force to overwrite them`,
                code: "SNAPSHOT_CONFLICT"
            });
            return true;
        }

        const decision = /^\/api\/snapshots\/([^/]+)\/decision$/.exec(pathname);

        if (decision && req.method === "POST") {

            const body = await jsonBody(req);
            const root = rootFor(shared, body.projectId);

            sendJson(res, 200, await RunSnapshots.decide(root, decodeURIComponent(decision[1]), body.paths, body.decision));
            return true;
        }

        /* UI-2.6: the empty Changes view's "create repository" action */
        if (pathname === "/api/snapshots/git-init" && req.method === "POST") {

            const body = await jsonBody(req);
            const root = rootFor(shared, body.projectId);

            sendJson(res, 200, await SnapshotGitInit.initRepository(root));
            return true;
        }

        const one = /^\/api\/snapshots\/([^/]+)$/.exec(pathname);

        if (one && req.method === "GET") {

            const { root, recordedOnly } = snapshotRead(shared, url);

            const runId = decodeURIComponent(one[1]);
            const expectedPair = reviewedPair(url, recordedOnly);

            sendJson(res, 200, await orNoGit(() => RunSnapshots.diff(root, runId, { recordedOnly, expectedPair }), {
                run_id: runId, files: [], patch: "", truncated: false
            }));
            return true;
        }

        if (review && req.method === "POST") {

            const body = await jsonBody(req);
            const root = rootFor(shared, body.projectId);

            const result = await ReviewRunner.review({
                root,
                callAI: options => shared.runtime.callAI(options),
                target: body.target || "diff",
                ref: body.ref || undefined,
                base: body.base || undefined,
                number: body.number,
                owner: body.owner || undefined,
                repo: body.repo || undefined,
                focus: body.focus,
                post: body.post === true,
                projectId: body.projectId || null
            });

            sendJson(res, 200, { ...result, fix_task: ReviewRunner.fixTask(result.findings, result.label) });
            return true;
        }

    } catch (error) {

        sendJson(res, statusOf(error), { error: error.message, ...(error.code ? { code: error.code } : {}) });
        return true;
    }

    sendJson(res, 404, { error: "not found" });
    return true;
};
