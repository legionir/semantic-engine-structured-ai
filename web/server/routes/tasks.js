"use strict";

/*
|--------------------------------------------------------------------------
| Upload and task routes
|--------------------------------------------------------------------------
|
| File uploads, @path completion for the composer and starting a task
| in the default workspace.
|
|   GET /api/mentions?projectId=&q=src/ap   up to 30 entries of the folder
|       named by q whose names start with its last segment, for the
|       composer's @ completion (roadmap P1-09). Read access to the
|       project; paths resolve through the workspace boundary.
|
| Called in order by the console's request handler (ServerImplementation).
| It returns true once it has answered the request, false when the request
| is not one of its routes, so the next group gets it.
*/

const core = require("../../../agent");
const consoleAuth = core.ConsoleAuth;
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { readMultipart } = require("../Multipart");
const { sendJson } = require("../Response");
const { readBody } = require("../RequestBody");
const { resolvePathInRoot, projectPath } = core.WorkspaceBoundary;
const Retention = core.Retention;
const BestEffort = core.BestEffort;

const MENTION_SKIP = new Set([".git", "node_modules", "upload_tmp"]);


/*
| Attachments live in <project>/upload_tmp so the model can read them, but
| they are not project files: a .gitignore keeps `git add .` from staging
| them (plan S5) and day-old ones are swept on the next upload (plan D3).
*/
function prepareUploadDirectory(root, now = Date.now()) {

    try {
        const ignore = projectPath(root, path.join("upload_tmp", ".gitignore"));
        fs.writeFileSync(ignore, "*\n", { mode: 0o644, flag: "wx" });
    } catch {
        /* a read-only project still accepts the upload */
    }

    /* attachments older than a day go (plan D3 also sweeps them daily) */
    Retention.sweepUploads(root, now);
}


function workspaceRootFor(runtime, projectId) {

    if (projectId) {
        try {
            const record = runtime.projects.registry().get(projectId);
            return record.workspaceRoot || record.rootPath;
        } catch (error) {
            throw Object.assign(error, { status: 404 });
        }
    }

    const context = runtime.createRuntimeContext();
    const root = context?.runtime?.workspace_root || context?.workspace_root;

    if (typeof root !== "string" || root.trim() === "") {
        throw Object.assign(new Error("workspace root is unavailable"), { status: 500 });
    }

    return root;
}


function mentionEntries(root, query) {

    const text = String(query || "").replace(/\\/g, "/").slice(0, 400);

    if (text.startsWith("/") || /^[A-Za-z]:/.test(text)) {
        return [];
    }

    const cut = text.lastIndexOf("/");
    const folder = cut === -1 ? "" : text.slice(0, cut + 1);
    const prefix = (cut === -1 ? text : text.slice(cut + 1)).toLowerCase();
    const realRoot = fs.realpathSync(root);
    let directory;

    try {
        directory = folder === "" ? realRoot : resolvePathInRoot(realRoot, folder, { mustExist: true });
    } catch {
        return [];
    }

    let entries;

    try {
        entries = fs.readdirSync(directory, { withFileTypes: true });
    } catch {
        return [];
    }

    return entries
        .filter(entry => !MENTION_SKIP.has(entry.name) && entry.name.toLowerCase().startsWith(prefix))
        .filter(entry => prefix.startsWith(".") || !entry.name.startsWith("."))
        .sort((a, b) => (b.isDirectory() - a.isDirectory()) || a.name.localeCompare(b.name))
        .slice(0, 30)
        .map(entry => ({
            path: `${folder}${entry.name}${entry.isDirectory() ? "/" : ""}`,
            type: entry.isDirectory() ? "directory" : "file"
        }));
}


module.exports = async function TasksRoutes(shared, request) {

    const {
        projectQueue,
        requestReasoningEffort,
        requestRunFlags,
        runtime,
        startTask,
        state
    } = shared;

    const {
        claims,
        pathname,
        refuse,
        req,
        requireUnscoped,
        res,
        url
    } = request;

    const projectAccess = core.RunProjectAccess.fromClaims(claims, null);

    /* ---------------------------------------------- @ completion */

    if (
        pathname === "/api/mentions" &&
        req.method === "GET"
    ) {
        const projectId = url.searchParams.get("projectId") || null;
        const permission = projectId
            ? consoleAuth.authorize(claims, { projectId, permission: "project:read" })
            : consoleAuth.authorizeUnscoped(claims, "project:read");

        if (refuse(permission)) return true;

        try {
            sendJson(res, 200, { entries: mentionEntries(workspaceRootFor(runtime, projectId), url.searchParams.get("q")) });
        } catch (error) {
            sendJson(res, error.status || 400, { error: error.message || "completion failed" });
        }

        return true;
    }

    /* ---------------------------------------------- uploads */

    if (
        pathname === "/api/uploads" &&
        req.method === "POST"
    ) {
        const projectId = url.searchParams.get("projectId") || null;
        const permission = projectId
            ? consoleAuth.authorize(claims, { projectId, permission: "project:write" })
            : consoleAuth.authorizeUnscoped(claims, "project:write");

        if (refuse(permission)) return true;

        const saved = [];
        const created = [];
        let uploadRoot;

        try {
            const multipart = await readMultipart(req);
            const files = multipart.files.filter(file => ["file", "files"].includes(file.fieldName));

            if (files.length === 0) {
                sendJson(res, 400, { error: "select at least one file to upload" });
                return true;
            }

            const rootPath = workspaceRootFor(runtime, projectId);
            const realRoot = fs.realpathSync(rootPath);
            uploadRoot = realRoot;
            fs.mkdirSync(projectPath(realRoot, "upload_tmp"), { recursive: true });
            prepareUploadDirectory(realRoot);

            for (const file of files) {
                const suppliedName = path.win32.basename(path.basename(file.filename || "file"));
                const originalExtension = path.extname(suppliedName);
                const extension = originalExtension.toLowerCase().replace(/[^a-z0-9.]/g, "").slice(0, 16);
                const stem = path.basename(suppliedName, originalExtension)
                    .normalize("NFKC")
                    .replace(/[^a-zA-Z0-9_-]+/g, "_")
                    .replace(/^[_-]+|[_-]+$/g, "")
                    .slice(0, 72) || "file";
                const storedName = `${stem}_${crypto.randomBytes(6).toString("hex")}${extension}`;
                const filePath = projectPath(realRoot, path.join("upload_tmp", storedName));

                const handle = fs.openSync(filePath, "wx", 0o600);
                try {
                    created.push({ filePath, identity: fs.fstatSync(handle) });
                    fs.writeFileSync(handle, file.data);
                } finally {
                    fs.closeSync(handle);
                }
                saved.push({
                    name: suppliedName || "file",
                    path: filePath,
                    size: file.data.length,
                    type: file.contentType
                });
            }

            sendJson(res, 201, { files: saved, project_id: projectId });
        } catch (error) {
            for (const { filePath, identity } of created) {
                try {
                    const target = projectPath(uploadRoot, path.relative(uploadRoot, filePath));
                    const current = fs.lstatSync(target, { throwIfNoEntry: false });
                    if (current?.isFile() && current.ino === identity.ino && current.dev === identity.dev) BestEffort.removeFile(target);
                } catch {
                    continue; /* the original upload path is no longer safe */
                }
            }
            sendJson(res, error.status || 400, { error: error.message || "file upload failed" });
        }

        return true;
    }

    /* ---------------------------------------------- tasks */

    if (
        pathname === "/api/tasks" &&
        req.method === "POST"
    ) {

        if (requireUnscoped("project:write")) {
            return true;
        }

        const body =
            await readBody(req);

        const task =
            typeof body.task === "string"
                ? body.task.trim()
                : "";
        let reasoningEffort;
        let runFlags;
        try {
            reasoningEffort = requestReasoningEffort(body);
            runFlags = requestRunFlags(body);
        } catch (error) {
            sendJson(res, error.status || 400, { error: error.message });
            return true;
        }

        if (task === "") {

            sendJson(res, 400, {
                error: "task is required"
            });

            return true;
        }

        /*
        | A busy console queues the message for its next turn, as a busy
        | project does (P1-04); `queue: false` (or PROJECT_QUEUE_MAX=0)
        | keeps the historical 409.
        */
        if (
            state.status === "running" &&
            !(state.discussion && state.discussion.status === "running") &&
            body.queue !== false &&
            projectQueue.enabled()
        ) {

            try {

                const item = projectQueue.add(null, task, { reasoningEffort, runFlags, projectAccess });

                sendJson(res, 202, {
                    accepted: true,
                    queued: true,
                    queued_message: item,
                    queue_length: projectQueue.view(null).items.length
                });

            } catch (error) {

                sendJson(res, error.status || 400, {
                    error: error.message,
                    ...(error.status === 429 ? { code: "PROJECT_QUEUE_FULL" } : {})
                });
            }

            return true;
        }

        if (
            state.status === "running" ||
            (
                state.discussion &&
                state.discussion.status === "running"
            )
        ) {

            sendJson(res, 409, {
                error:
                    state.status === "running"
                        ? "a task is already running"
                        : "a discussion is already running"
            });

            return true;
        }

        /* the run continues in the background */

        startTask(task, { reasoningEffort, runFlags, projectAccess }).catch(error => {
            shared.logs?.error("task", error?.message || "background task failed", {
                status: error?.status || 500
            });
        });

        sendJson(res, 202, { accepted: true });

        return true;
    }

    return false;
};


module.exports.prepareUploadDirectory = prepareUploadDirectory;
