"use strict";

/*
|--------------------------------------------------------------------------
| File manager routes
|--------------------------------------------------------------------------
|
|   GET    /api/files?path=                 list a directory
|   POST   /api/files                       create {path, type, content?}
|   DELETE /api/files?path=&recursive=1     delete a file or directory
|   GET    /api/files/content?path=         read a text file
|   PUT    /api/files/content               save {path, content, expected_mtime_ms?}
|   POST   /api/files/rename                rename / move {from, to}
|   POST   /api/files/copy                  copy a file or folder {from, to}
|   POST   /api/files/extract               extract an archive {path} into a
|                                           new folder beside it
|   GET    /api/files/download?path=        the raw file as an attachment;
|                                           &archive=1 zips a folder (the
|                                           whole project at the root)
|   PUT    /api/files/upload?path=&overwrite=1
|                                           store the raw request body (any
|                                           bytes) at path; 409 when it exists
|                                           unless overwrite=1
|
| Every route takes an optional `projectId` (query or body) to work in a
| registered project's files instead of the default project's. Admin token only,
| and only while CONSOLE_FILE_MANAGER_ENABLED is on.
*/

const fs = require("fs");
const path = require("path");
const { pipeline } = require("stream/promises");

const { readBody } = require("../RequestBody");
const { sendJson } = require("../Response");
const { openConsoleProjectStorage, auditConsoleProjectStorage } = require("../services/project-file-storage");
const { createZip } = require("../console/archive-create");
const { readEditor, writeEditor } = require("../console/reviewed-text-edit");
const { searchFolder } = require("../console/file-name-search");
const { sha256, validRevision, readReviewedCopy, readReviewedText, requirePreviewBytes } = require("../console/reviewed-file-copy");


async function jsonBody(req, maxBytes) {
    try {
        const body = await readBody(req, { maxBytes });
        if (!body || typeof body !== "object" || Array.isArray(body)) {
            throw Object.assign(new Error("request body must be a JSON object"), { status: 400 });
        }
        return body;
    } catch (error) {
        throw Object.assign(new Error(error.message), {
            status: error.status || (/too large/.test(error.message) ? 413 : 400)
        });
    }
}


function deleteExpectation(query) {
    const stamp = query.get("expected_mtime_ms");
    const type = query.get("expected_type");
    const revisions = query.getAll("expected_delete_revision");
    if (stamp === null && type === null && !revisions.length) return null; // existing non-UI clients
    if (stamp === null || !/^-?\d+$/.test(stamp) || !Number.isSafeInteger(Number(stamp)) ||
        !["file", "directory", "symlink", "other"].includes(type)) {
        throw Object.assign(new Error("Deletion check requires the listed modification time and entry type."), { status: 400 });
    }
    if (revisions.length && (revisions.length !== 1 || !validRevision(revisions[0]) || query.getAll("projectId").length > 1 ||
        query.getAll("path").length !== 1 || !query.get("path") || query.get("projectId") === "")) {
        throw Object.assign(new Error("Deletion review requires one listed item in the selected workspace."), { status: 400 });
    }
    return { mtimeMs: Number(stamp), type, ...(revisions.length ? { revision: revisions[0], projectId: query.get("projectId") } : {}) };
}

function listRevision(query, projectId) {
    const revisions = query.getAll("expected_revision");
    if (!revisions.length) return null;
    if (revisions.length !== 1 || !validRevision(revisions[0]) || !projectId ||
        query.getAll("projectId").length !== 1 || !query.get("path") || query.getAll("path").length !== 1 || query.has("archive")) {
        throw Object.assign(new Error("Choose one listed file revision in one exact project."), { status: 400 });
    }
    return revisions[0];
}


function uploadReview(query, overwrite) {
    const marker = query.getAll("review_upload");
    const revisions = query.getAll("expected_upload_revision");
    if (!marker.length && !revisions.length) return undefined;
    const projectId = query.get("projectId");
    if (marker.length !== 1 || marker[0] !== "1" || revisions.length !== (overwrite ? 1 : 0) ||
        query.getAll("overwrite").length !== (overwrite ? 1 : 0) ||
        (overwrite && !validRevision(revisions[0])) || projectId === "" || query.getAll("projectId").length > 1 ||
        !query.get("path") || query.getAll("path").length !== 1) {
        throw Object.assign(new Error("Reviewed uploads require one selected workspace, path and replacement revision."), { status: 400 });
    }
    return { projectId, expected: revisions[0] };
}


async function sendFolderSearch(res, files, projectId, folder, term) {
    const abort = new AbortController();
    const closed = () => { if (!res.writableFinished) abort.abort(); };
    res.once("close", closed);
    try {
        if (res.destroyed) return;
        res.setHeader("cache-control", "no-store");
        const result = await searchFolder(files, projectId, folder, term, abort.signal);
        if (!res.destroyed && !abort.signal.aborted) sendJson(res, 200, result);
    } catch (error) {
        if (!res.destroyed && !abort.signal.aborted) throw error;
    } finally { res.off("close", closed); }
}


function contentDisposition(name) {
    const fallback = name.replace(/[^\x20-\x7e]|["\\]/g, "_");
    return `attachment; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}


module.exports = async function FileRoutes(shared, request) {

    const { pathname, req, res, url } = request;

    if (pathname !== "/api/files" && !pathname.startsWith("/api/files/")) {
        return false;
    }

    if (request.requireAdmin()) return true;

    if (!shared.runtime.settings.get("CONSOLE_FILE_MANAGER_ENABLED")) {
        sendJson(res, 403, { error: "The file manager is disabled (CONSOLE_FILE_MANAGER_ENABLED=false)." });
        return true;
    }

    const query = url.searchParams;
    const audited = (projectId, action, run) => auditConsoleProjectStorage(shared, projectId, action, request.passwordSessionAuthenticated, run);
    const maxBody = () => (Number(shared.runtime.settings.get("CONSOLE_FILE_MAX_BYTES")) || 2 * 1024 * 1024) * 6 + 65536;

    try {

        if (pathname === "/api/files") {

            if (req.method === "GET") {
                const projectId = query.get("projectId");
                const reviewed = query.get("view") === "desktop-listed";
                const deleteView = query.get("view") === "console-delete";
                if ((reviewed && (!projectId || query.getAll("projectId").length !== 1)) ||
                    (deleteView && (projectId === "" || query.getAll("projectId").length > 1))) {
                    sendJson(res, 400, { error: "Choose one workspace for this listed review." });
                    return true;
                }
                const search = query.getAll("name_query");
                if (search.length && (!reviewed || search.length !== 1 || query.getAll("path").length !== 1 || query.getAll("view").length !== 1)) {
                    sendJson(res, 400, { error: "Search one exact project folder by name." });
                    return true;
                }
                const files = openConsoleProjectStorage(shared, projectId);
                const folder = query.get("path");
                if (search.length) await sendFolderSearch(res, files, projectId, folder, search[0]);
                else sendJson(res, 200, await files.list(folder || ".", { copyProject: reviewed ? projectId : "", deleteProject: deleteView ? projectId : undefined }));
                return true;
            }

            if (req.method === "POST") {
                const body = await jsonBody(req, maxBody());
                const entry = await audited(body.projectId, "create", files => files.create(body.path, body.type, body.content ?? ""));
                sendJson(res, 201, { entry });
                return true;
            }

            if (req.method === "DELETE") {
                const removed = await audited(query.get("projectId"), "delete", files =>
                    files.remove(query.get("path"), query.get("recursive") === "1", deleteExpectation(query)));
                sendJson(res, 200, { removed });
                return true;
            }

            sendJson(res, 405, { error: "method not allowed" });
            return true;
        }

        if (pathname === "/api/files/content") {

            if (req.method === "GET") {
                const projectId = query.get("projectId");
                const revision = listRevision(query, projectId);
                const selected = query.get("path");
                const editor = query.get("view") === "console-editor";
                if (editor && (revision || !selected || query.getAll("path").length !== 1 || query.getAll("projectId").length > 1 || projectId === "")) {
                    sendJson(res, 400, { error: "Open one exact file in the Console editor." });
                    return true;
                }
                const result = await audited(projectId, "read", files => {
                    if (editor) return readEditor(files, projectId, selected);
                    if (revision) return readReviewedText(files, projectId, selected, revision);
                    return files.read(selected, { strictUtf8: query.get("encoding") === "utf8-strict" });
                });
                sendJson(res, 200, result);
                return true;
            }

            if (req.method === "PUT") {
                const body = await jsonBody(req, maxBody());
                const reviewed = Object.hasOwn(body, "expected_edit_revision");
                if (reviewed && (!validRevision(body.expected_edit_revision) || typeof body.path !== "string" || !body.path || body.projectId === "")) {
                    sendJson(res, 400, { error: "Save requires the opened file revision in the exact workspace." });
                    return true;
                }
                const entry = await audited(body.projectId, "save", files => reviewed
                    ? writeEditor(files, body.projectId ?? null, body.path, body.content, body.expected_edit_revision)
                    : files.write(body.path, body.content, body.expected_mtime_ms));
                sendJson(res, 200, { entry });
                return true;
            }

            sendJson(res, 405, { error: "method not allowed" });
            return true;
        }

        if (pathname === "/api/files/rename") {

            if (req.method !== "POST") {
                sendJson(res, 405, { error: "method not allowed" });
                return true;
            }

            const body = await jsonBody(req, 16 * 1024);
            const entry = await audited(body.projectId, "move", files => files.rename(body.from, body.to));
            sendJson(res, 200, { entry });
            return true;
        }

        if (pathname === "/api/files/copy") {

            if (req.method !== "POST") {
                sendJson(res, 405, { error: "method not allowed" });
                return true;
            }

            const body = await jsonBody(req, 16 * 1024);
            const entry = await audited(body.projectId, "copy", files => files.copy(body.from, body.to));
            sendJson(res, 201, { entry });
            return true;
        }

        /* an archive is extracted beside itself; what it expands to is
           capped at a few times the largest upload */
        if (pathname === "/api/files/extract") {

            if (req.method !== "POST") {
                sendJson(res, 405, { error: "method not allowed" });
                return true;
            }

            const body = await jsonBody(req, 16 * 1024);
            const uploadMax = Number(shared.runtime.settings.get("CONSOLE_FILE_UPLOAD_MAX_BYTES"));
            const listMax = Number(shared.runtime.settings.get("CONSOLE_FILE_LIST_MAX"));
            const extracted = await audited(body.projectId, "extract", files => files.extract(body.path, {
                maxBytes: uploadMax * 4,
                maxEntries: Math.max(listMax, 1000) * 10
            }));
            sendJson(res, 201, extracted);
            return true;
        }

        if (pathname === "/api/files/upload") {

            if (req.method !== "PUT") {
                sendJson(res, 405, { error: "method not allowed" });
                return true;
            }

            const limit = Number(shared.runtime.settings.get("CONSOLE_FILE_UPLOAD_MAX_BYTES"));
            const declared = Number(req.headers["content-length"]);

            /* refuse before reading a byte when the size is known up front;
               the stream is still counted for a body sent without a length */
            if (Number.isFinite(declared) && declared > limit) {
                res.setHeader("connection", "close");
                sendJson(res, 413, { error: `The upload is larger than CONSOLE_FILE_UPLOAD_MAX_BYTES (${limit} bytes).` });
                req.resume();
                return true;
            }

            try {
                const overwrite = query.get("overwrite") === "1";
                const review = uploadReview(query, overwrite);
                const entry = await audited(query.get("projectId"), "upload", files => files.upload(query.get("path"), req, { overwrite, maxBytes: limit, review }));
                sendJson(res, entry.created ? 201 : 200, { entry });
            } catch (error) {
                if (error.status === 413) {
                    res.setHeader("connection", "close");
                    sendJson(res, 413, { error: error.message });
                    req.resume();
                    return true;
                }
                throw error;
            }
            return true;
        }

        if (pathname === "/api/files/download") {

            if (req.method !== "GET") {
                sendJson(res, 405, { error: "method not allowed" });
                return true;
            }

            const projectId = query.get("projectId");
            const revision = listRevision(query, projectId);
            const expectedPreview = req.headers["x-agent-os-preview-sha256"] ?? req.headers["x-agent-os-text-sha256"];
            const mediaPreview = query.get("view") === "desktop-preview";
            if ((mediaPreview && !revision) || (expectedPreview !== undefined && (!revision || !validRevision(expectedPreview)))) {
                sendJson(res, 400, { error: "Preview and copy review require the listed revision and a valid checksum if supplied." });
                return true;
            }
            if (revision) {
                const copy = await audited(projectId, "download", async files => {
                    const selected = await readReviewedCopy(files, projectId, query.get("path"), revision);
                    requirePreviewBytes(selected.data, expectedPreview);
                    return selected;
                });
                res.writeHead(200, {
                    "content-type": "application/octet-stream", "content-disposition": contentDisposition(copy.name),
                    "content-length": copy.data.length, "cache-control": "no-store", "x-content-type-options": "nosniff",
                    ...(mediaPreview ? { "x-agent-os-preview-sha256": sha256(copy.data) } : {})
                });
                res.end(copy.data);
                return true;
            }

            /* a folder as a zip: the walk (and its refusals) ends before the first byte */
            if (query.get("archive") === "1") {
                const abort = new AbortController();
                const closed = () => { if (!res.writableFinished) abort.abort(); };
                res.once("close", closed);
                try {
                    if (res.destroyed) return true;
                    const { folder, zip } = await audited(projectId, "download", async files => {
                        const folder = await files.openFolderForDownload(query.get("path"));
                        const exclude = [path.join(files.root, ".agent")]; /* legacy private state */
                        const record = projectId ? shared.runtime.projects.registry().get(projectId) : null;
                        if (record?.dataRoot) exclude.push(record.dataRoot);
                        return { folder, zip: await createZip(folder.target, { signal: abort.signal, exclude }) };
                    });
                    res.writeHead(200, {
                        "content-type": "application/zip",
                        "content-disposition": contentDisposition(`${folder.name}.zip`),
                        "cache-control": "no-store",
                        "x-content-type-options": "nosniff"
                    });
                    await pipeline(zip, res, { signal: abort.signal });
                } catch (error) {
                    if (!abort.signal.aborted && !res.headersSent) throw error;
                    res.destroy();
                } finally {
                    res.off("close", closed);
                }
                return true;
            }

            const file = await audited(projectId, "download", files => files.openForDownload(query.get("path")));
            res.writeHead(200, {
                "content-type": "application/octet-stream",
                "content-disposition": contentDisposition(file.name),
                "content-length": file.size,
                "cache-control": "no-store",
                "x-content-type-options": "nosniff"
            });
            try {
                // Also close the source descriptor if a bounded preview stops reading.
                await pipeline(fs.createReadStream(file.target), res);
            } catch (error) {
                if (error.code !== "ERR_STREAM_PREMATURE_CLOSE") res.destroy();
            }
            return true;
        }

        sendJson(res, 404, { error: "unknown file manager route" });
        return true;

    } catch (error) {
        if (!error.status && shared.logs) {
            shared.logs.error("server", `file manager ${req.method} ${pathname} failed: ${error.message}`, { stack: String(error.stack || "").slice(0, 4000) });
        }
        sendJson(res, error.status || 500, {
            error: error.message,
            ...(error.current_mtime_ms !== undefined ? { current_mtime_ms: error.current_mtime_ms } : {}),
            ...(error.exists ? { exists: true } : {}),
            ...(error.uploadRevision ? { uploadRevision: error.uploadRevision } : {}),
            ...(error.currentEditRevision ? { currentEditRevision: error.currentEditRevision, currentTextExcerpt: error.currentTextExcerpt } : {})
        });
        return true;
    }
};
