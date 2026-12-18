"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { isUtf8 } = require("node:buffer");

const COPY_LIMIT = 4 * 1024 * 1024;
const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");
const revisionPattern = /^[a-f0-9]{64}$/;
const validRevision = value => typeof value === "string" && value.length === 64 && revisionPattern.test(value);
const changed = () => Object.assign(new Error("The listed file changed. Refresh this folder and choose it again."), { status: 409 });
const tooLarge = () => Object.assign(new Error("The listed file exceeds this read limit."), { status: 413 });

// This is an opaque comparison token for one authorized listing, not a
// content signature or an access credential. No inode or host path is sent.
function listedFileRevision(projectId, root, relative, stats, purpose = "listed-file-v1") {
    return createHash("sha256").update(JSON.stringify([purpose, projectId, root, relative,
        ...["dev", "ino", "size", "mtimeNs", "ctimeNs"].map(key => String(stats[key]))])).digest("hex");
}

async function readReviewedCopy(files, projectId, relative, expected, limit = COPY_LIMIT) {
    const target = files.resolve(relative, { mustExist: true, noFollow: true });
    const name = files.relative(target);
    const matches = stat => stat?.isFile() && listedFileRevision(projectId, files.root, name, stat) === expected;
    let source;
    try {
        const info = await fs.promises.lstat(target, { bigint: true, throwIfNoEntry: false });
        if (!matches(info)) throw changed();
        if (info.size > BigInt(limit)) throw tooLarge();
        source = await fs.promises.open(target, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0));
        if (!matches(await source.stat({ bigint: true }))) throw changed();
        const buffer = Buffer.alloc(Number(info.size) + 1);
        let offset = 0;
        while (offset < buffer.length) {
            const { bytesRead } = await source.read(buffer, offset, buffer.length - offset, offset);
            if (bytesRead === 0) break;
            offset += bytesRead;
        }
        if (offset !== Number(info.size) || !matches(await source.stat({ bigint: true })) ||
            !matches(await fs.promises.lstat(target, { bigint: true, throwIfNoEntry: false }))) throw changed();
        return { name: path.basename(target), data: buffer.subarray(0, offset), target, info };
    } catch (error) {
        if (["ENOENT", "ENOTDIR", "ELOOP"].includes(error.code)) throw changed();
        if (["EACCES", "EPERM"].includes(error.code)) throw Object.assign(new Error("The listed file can no longer be read."), { status: 403 });
        throw error;
    } finally { if (source) await source.close(); }
}

async function readReviewedText(files, projectId, relative, expected) {
    const limit = Math.max(0, Math.trunc(Math.min(files.maxBytes(), 256 * 1024)));
    const { target, info, data } = await readReviewedCopy(files, projectId, relative, expected, limit);
    const description = files.describe(target, info);
    const base = { ...description, binary: false, too_large: false, content: null };
    if (data.subarray(0, Math.min(data.length, files.probeBytes())).includes(0)) return { ...base, binary: true };
    if (!isUtf8(data)) return { ...base, unsupported_encoding: true };
    return { ...base, content: data.toString("utf8"), textSha256: sha256(data) };
}

function requirePreviewBytes(data, expected) {
    if (expected !== undefined && sha256(data) !== expected) throw changed();
}

const listedDeletionRevision = (projectId, root, relative, stats) => listedFileRevision(projectId, root, relative, stats, "listed-delete-v1");
const uploadRevision = (projectId, root, relative, stats) => listedFileRevision(projectId, root, relative, stats, "upload-replace-v1");
function uploadChecks(files, target, review) {
    const relative = files.relative(target);
    const current = () => fs.lstatSync(target, { bigint: Boolean(review), throwIfNoEntry: false });
    const revision = info => review && info?.isFile() ? uploadRevision(review.projectId, files.root, relative, info) : null;
    return {
        current,
        collision(info) {
            return Object.assign(new Error(`Already exists: ${relative}`), { status: 409, exists: true, uploadRevision: revision(info) });
        },
        verify(info) {
            if (review?.expected && revision(info) !== review.expected) {
                throw Object.assign(new Error("The upload destination changed. Choose the file and review the replacement again."), { status: 409 });
            }
        }
    };
}

module.exports = { sha256, validRevision, listedFileRevision, listedDeletionRevision, uploadChecks, readReviewedCopy, readReviewedText, requirePreviewBytes };
