"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { translate } = require("./file-manager");
const { listedFileRevision } = require("./reviewed-file-copy");

const NAME_LIMIT = 10_000;
const MATCH_LIMIT = 120;
const failure = (status, message) => Object.assign(new Error(message), { status });
const normalized = value => value.normalize("NFC").toLowerCase();

async function searchFolder(files, projectId, relative, query, signal) {
    if (typeof relative !== "string" || (relative !== "." && (!relative || relative.length > 4096 || /[\\\0]/.test(relative) ||
        relative.split("/").some(part => !part || part === "." || part === ".."))) ||
        typeof query !== "string" || !query.trim() || query.length > 100 || /[\x00-\x1f\x7f]/.test(query)) {
        throw failure(400, "Choose one folder and a filename search of up to 100 characters.");
    }
    const term = normalized(query.trim());
    try {
        signal?.throwIfAborted();
        const target = files.resolve(relative, { mustExist: true, noFollow: true });
        if (files.relative(target) !== relative) throw failure(404, "This folder is no longer available at the selected project path.");
        const before = await fs.promises.lstat(target, { bigint: true });
        if (!before.isDirectory()) throw failure(404, "Search is available only in the selected ordinary folder.");
        let visited = 0, truncated = false;
        const entries = [];
        for await (const dirent of await fs.promises.opendir(target, { bufferSize: 8 })) {
            signal?.throwIfAborted();
            if (visited++ === NAME_LIMIT) { truncated = true; break; }
            const { name } = dirent;
            if (!normalized(name).includes(term) || (!dirent.isFile() && !dirent.isDirectory())) continue;
            const child = path.join(target, name);
            // Use the same accepted path policy as preview/file opens and keep
            // the result at this exact child, not a canonical sibling path.
            if (files.resolve(files.relative(child), { noFollow: true }) !== child) continue;
            const info = await fs.promises.lstat(child, { bigint: true }).catch(error => { if (error.code !== "ENOENT") throw error; return null; });
            if (!info || (!info.isFile() && !info.isDirectory())) continue;
            if (entries.length === MATCH_LIMIT) { truncated = true; break; }
            const entry = files.describe(child, info);
            if (info.isFile()) entry.revision = listedFileRevision(projectId, files.root, entry.path, info);
            entries.push(entry);
        }
        signal?.throwIfAborted();
        const after = await fs.promises.lstat(target, { bigint: true }).catch(error => { if (error.code !== "ENOENT") throw error; return null; });
        if (!after?.isDirectory() || before.dev !== after.dev || before.ino !== after.ino || before.birthtimeNs !== after.birthtimeNs ||
            files.resolve(relative, { mustExist: true, noFollow: true }) !== target) throw failure(409, "The searched folder changed. Open it again to search.");
        entries.sort((a, b) => Number(b.type === "directory") - Number(a.type === "directory") || a.name.localeCompare(b.name));
        return { path: relative, parent: relative === "." ? null : path.posix.dirname(relative), truncated, entries };
    } catch (error) {
        signal?.throwIfAborted();
        throw translate(error, relative);
    }
}

module.exports = { searchFolder };
