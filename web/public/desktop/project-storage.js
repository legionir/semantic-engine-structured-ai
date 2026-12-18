import { apiFetch } from "../app/auth-transport.js";

const maxDownload = 4 * 1024 * 1024;
const unavailable = () => failure("STORAGE_UNAVAILABLE");
const badScope = () => failure("STORAGE_INVALID_SCOPE");
const tooLarge = () => failure("STORAGE_TOO_LARGE");
const validRevision = value => typeof value === "string" && value.length === 64 && /^[a-f0-9]{64}$/.test(value);

function failure(code) {
    return Object.assign(new Error(code), { code });
}

function relative(path, allowRoot = false) {
    if (allowRoot && path === ".") return true;
    return typeof path === "string" && path.length > 0 && !/[\\\0]/.test(path) &&
        path.split("/").every(part => part.length && part !== "." && part !== "..");
}

function expectedParent(path) {
    if (path === ".") return null;
    return path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : ".";
}

function listing(data, path) {
    if (data?.path !== path || data.parent !== expectedParent(path) || typeof data.truncated !== "boolean" || !Array.isArray(data.entries)) throw unavailable();
    const entries = [];
    for (const row of data.entries) {
        if (!row || (row.type !== "directory" && row.type !== "file")) continue;
        const { name, path: child, type, size } = row;
        if (!relative(child) || typeof name !== "string" || !name || name.includes("/") ||
            child !== (path === "." ? name : `${path}/${name}`) ||
            (type === "file" ? !Number.isSafeInteger(size) || size < 0 : size !== null)) continue;
        entries.push({ name, path: child, type, size, ...(type === "file" && validRevision(row.revision) ? { revision: row.revision } : {}) });
    }
    return { path, parent: data.parent, truncated: data.truncated, entries };
}

function textPreview(data, path, checked) {
    if (data?.path !== path || data.type !== "file" || typeof data.binary !== "boolean" || typeof data.too_large !== "boolean" ||
        (data.unsupported_encoding !== undefined && data.unsupported_encoding !== true) ||
        (data.content !== null && typeof data.content !== "string") ||
        (typeof data.content === "string" && (data.binary || data.too_large || data.unsupported_encoding))) throw unavailable();
    const { binary, too_large, unsupported_encoding, content, textSha256 } = data;
    if (checked && typeof content === "string" && !validRevision(textSha256)) throw unavailable();
    return { path, binary, too_large, unsupported_encoding: unsupported_encoding === true, content,
        ...(checked && typeof content === "string" ? { textSha256 } : {}) };
}

async function json(response) {
    try { return await response.json(); } catch { throw unavailable(); }
}

async function readBounded(response, limit) {
    if (!response.body) throw unavailable();
    const length = response.headers.get("content-length");
    if (response.headers.get("content-type") !== "application/octet-stream" || (length !== null && !/^\d+$/.test(length))) {
        await response.body.cancel();
        throw unavailable();
    }
    if (length !== null && Number(length) > limit) {
        await response.body.cancel();
        throw tooLarge();
    }
    const reader = response.body.getReader();
    // A listing size is a hint. Count the actual stream, even without Content-Length.
    const output = new Uint8Array(limit);
    let count = 0;
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) {
                if (length !== null && count !== Number(length)) throw unavailable();
                return output.subarray(0, count);
            }
            if (count + value.length > limit) {
                await reader.cancel();
                throw tooLarge();
            }
            output.set(value, count);
            count += value.length;
        }
    } finally { reader.releaseLock(); }
}

// Trusted operator shell only. Every call uses the existing authenticated
// Console File API; binding a project here creates no server-side grant.
export function projectStorage(projectId) {
    if (typeof projectId !== "string" || !projectId.length || projectId.length > 200 || projectId.includes("\0")) throw badScope();
    async function get(endpoint, path, cancel, revision, previewSha256, mediaPreview = false, search) {
        if (!relative(path, !endpoint)) throw badScope();
        const query = new URLSearchParams({ projectId, path });
        if (!endpoint) query.set("view", "desktop-listed");
        if (search !== undefined) query.set("name_query", search);
        if (mediaPreview) query.set("view", "desktop-preview");
        if (endpoint === "/content") query.set("encoding", "utf8-strict");
        if (revision !== undefined) {
            if (!validRevision(revision)) throw badScope();
            query.set("expected_revision", revision);
        }
        if (previewSha256 !== undefined && (!revision || !validRevision(previewSha256))) throw badScope();
        const timeout = AbortSignal.timeout(8000);
        let response;
        try {
            response = await apiFetch(`/api/files${endpoint}?${query}`, {
                cache: "no-store", credentials: "same-origin", redirect: "error",
                ...(previewSha256 === undefined ? {} : { headers: { "x-agent-os-preview-sha256": previewSha256 } }),
                signal: cancel ? AbortSignal.any([timeout, cancel]) : timeout
            });
        } catch { throw unavailable(); }
        if (response.ok) return response;
        if (response.status === 401 || response.status === 403) throw failure("STORAGE_FORBIDDEN");
        if (response.status === 404) throw failure("STORAGE_NOT_FOUND");
        if ((endpoint === "/download" || revision !== undefined) && response.status === 413) throw tooLarge();
        if (revision !== undefined && response.status === 409) throw failure("STORAGE_CHANGED");
        throw unavailable();
    }
    return Object.freeze({
        async list(path = ".", signal) { return listing(await json(await get("", path, signal)), path); },
        async searchFolder(path, term, signal) {
            if (typeof term !== "string" || !term.trim() || term.length > 100 || /[\x00-\x1f\x7f]/.test(term)) throw badScope();
            const data = await json(await get("", path, signal, undefined, undefined, false, term.trim()));
            if (!Array.isArray(data?.entries) || data.entries.length > 120) throw unavailable();
            return listing(data, path);
        },
        async previewText(path, signal, revision) { return textPreview(await json(await get("/content", path, signal, revision)), path, revision !== undefined); },
        async readBytes(path, limit, signal, revision, previewSha256) {
            if (!Number.isSafeInteger(limit) || limit < 0 || limit > maxDownload) throw badScope();
            return readBounded(await get("/download", path, signal, revision, previewSha256), limit);
        },
        async previewBytes(path, limit, signal, revision) {
            if (!Number.isSafeInteger(limit) || limit < 0 || limit > maxDownload || !validRevision(revision)) throw badScope();
            const response = await get("/download", path, signal, revision, undefined, true);
            const previewSha256 = response.headers.get("x-agent-os-preview-sha256");
            if (!validRevision(previewSha256)) {
                await response.body?.cancel();
                throw unavailable();
            }
            return { bytes: await readBounded(response, limit), previewSha256 };
        }
    });
}
