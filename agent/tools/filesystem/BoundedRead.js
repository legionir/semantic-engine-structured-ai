"use strict";

const fs = require("node:fs");

const MAX_READ_BYTES = 1024 * 1024;

async function readFileBounded(target) {
    const { O_RDONLY, O_NONBLOCK = 0, O_NOFOLLOW = 0 } = fs.constants;
    if (!(await fs.promises.lstat(target)).isFile()) throw new Error("Expected a regular file.");
    const file = await fs.promises.open(target, O_RDONLY | O_NONBLOCK | O_NOFOLLOW);
    try {
        const stats = await file.stat();
        if (!stats.isFile()) throw new Error("Expected a regular file.");
        if (stats.size > MAX_READ_BYTES) throw new Error(`File exceeds the ${MAX_READ_BYTES}-byte read limit.`);
        const buffer = Buffer.allocUnsafe(stats.size + 1);
        let read = 0;
        while (read < buffer.length) {
            const next = await file.read(buffer, read, buffer.length - read, read);
            if (next.bytesRead === 0) return { buffer: buffer.subarray(0, read), stats };
            read += next.bytesRead;
        }
        throw new Error("File changed while it was being read; try again.");
    } finally {
        await file.close();
    }
}

module.exports = { readFileBounded, MAX_READ_BYTES };
