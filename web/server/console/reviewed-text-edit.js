"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { isUtf8 } = require("node:buffer");
const { sha256, listedFileRevision, readReviewedCopy } = require("./reviewed-file-copy");
const { looksBinary } = require("./file-manager");

const failure = (status, message, extra) => Object.assign(new Error(message), { status, ...extra });
const excerptLimit = 2048;
function conflict(entry) {
    let review;
    if (entry?.editRevision) {
        const text = entry.content.slice(0, excerptLimit).replace(/[\ud800-\udbff]$/, "");
        review = { currentEditRevision: entry.editRevision, current_mtime_ms: entry.mtime_ms,
            currentTextExcerpt: { text, truncated: text.length < entry.content.length } };
    }
    return failure(409, "The opened file changed on disk. Reload or review the current file before replacing it.", review);
}
const readRevision = (project, files, target, info) => listedFileRevision(project, files.root, files.relative(target), info);
const editorRevision = (project, files, target, info, data) => sha256(JSON.stringify(["console-editor-v1", readRevision(project, files, target, info), sha256(data)]));

async function readEditor(files, project, relative, capture) {
    const target = files.resolve(relative, { mustExist: true, noFollow: true });
    const stat = await fs.promises.lstat(target, { bigint: true, throwIfNoEntry: false });
    if (!stat) throw failure(404, "This file no longer exists.");
    if (!stat.isFile()) throw failure(400, "The editor can open only an ordinary file.");
    const limit = files.maxBytes();
    const base = { ...files.describe(target, stat), binary: false, too_large: false, content: null };
    if (stat.size > BigInt(limit)) return { ...base, too_large: true, max_bytes: limit };
    const { data, info } = await readReviewedCopy(files, project, relative, readRevision(project, files, target, stat), limit);
    if (looksBinary(data, files.probeBytes())) return { ...base, binary: true };
    if (!isUtf8(data)) return { ...base, unsupported_encoding: true };
    if (capture) capture.targetRevision = readRevision(project, files, target, info);
    return { ...base, content: data.toString("utf8"), editRevision: editorRevision(project, files, target, info, data) };
}

async function writeEditor(files, project, relative, content, expected) {
    if (typeof content !== "string") throw failure(400, "content must be a string");
    const bytes = Buffer.from(content, "utf8");
    if (bytes.length > files.maxBytes()) throw failure(413, "This text is larger than the Console editor file limit.");
    async function verify(capture) {
        let entry;
        try { entry = await readEditor(files, project, relative, capture); }
        catch (error) { if (error.status === 404 || error.status === 409) throw conflict(); throw error; }
        if (entry.editRevision !== expected) throw conflict(entry);
        return entry;
    }
    await verify();
    const target = files.resolve(relative, { mustExist: true, noFollow: true });
    const staging = files.stage(path.dirname(target));
    try {
        const initial = fs.lstatSync(target);
        const staged = await fs.promises.open(staging.path, "wx", initial.mode & 0o777);
        try {
            await staged.writeFile(bytes);
            if (process.platform !== "win32") await staged.chmod(initial.mode & 0o777);
            await staged.sync();
        } finally { await staged.close(); }
        const checked = {};
        await verify(checked);
        if (files.resolve(relative, { mustExist: true, noFollow: true }) !== target) throw conflict();
        staging.assertOwned();
        const current = fs.lstatSync(target, { bigint: true, throwIfNoEntry: false });
        if (!current?.isFile() || readRevision(project, files, target, current) !== checked.targetRevision) throw conflict();
        fs.renameSync(staging.path, target);
        const info = fs.lstatSync(target, { bigint: true });
        return { ...files.describe(target, info), created: false, editRevision: editorRevision(project, files, target, info, bytes) };
    } finally { staging.clean(); }
}

module.exports = { readEditor, writeEditor };
