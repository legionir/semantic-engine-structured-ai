"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");

const COPY_LIMIT = 4 * 1024 * 1024;
const revisionPattern = /^[a-f0-9]{64}$/;
const validRevision = value => typeof value === "string" && value.length === 64 && revisionPattern.test(value);
const changed = () => Object.assign(new Error("The listed file changed. Refresh this folder and choose it again."), { status: 409 });
const tooLarge = () => Object.assign(new Error("The listed copy is limited to 4 MiB."), { status: 413 });

// This is an opaque comparison token for one authorized listing, not a
// content signature or an access credential. No inode or host path is sent.
function listedFileRevision(projectId, root, relative, stats) {
    return createHash("sha256").update(JSON.stringify(["listed-file-v1", projectId, root, relative,
        ...["dev", "ino", "size", "mtimeNs", "ctimeNs"].map(key => String(stats[key]))])).digest("hex");
}

async function readReviewedCopy(files, projectId, relative, expected) {
    const target = files.resolve(relative, { mustExist: true, noFollow: true });
    const name = files.relative(target);
    const matches = stat => stat?.isFile() && listedFileRevision(projectId, files.root, name, stat) === expected;
    let source;
    try {
        const info = await fs.promises.lstat(target, { bigint: true, throwIfNoEntry: false });
        if (!matches(info)) throw changed();
        if (info.size > BigInt(COPY_LIMIT)) throw tooLarge();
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
        return { name: path.basename(target), data: buffer.subarray(0, offset) };
    } catch (error) {
        if (["ENOENT", "ENOTDIR", "ELOOP"].includes(error.code)) throw changed();
        if (["EACCES", "EPERM"].includes(error.code)) throw Object.assign(new Error("The listed file can no longer be read."), { status: 403 });
        throw error;
    } finally { if (source) await source.close(); }
}

module.exports = { validRevision, listedFileRevision, readReviewedCopy };
