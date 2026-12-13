"use strict";

const fs = require("node:fs");

const MAX_READ_BYTES = 1024 * 1024;

async function withBoundedFile(target, use) {
    const { O_RDONLY, O_NONBLOCK = 0, O_NOFOLLOW = 0 } = fs.constants;
    if (!(await fs.promises.lstat(target)).isFile()) throw new Error("Expected a regular file.");
    const file = await fs.promises.open(target, O_RDONLY | O_NONBLOCK | O_NOFOLLOW);
    try {
        const stats = await file.stat();
        if (!stats.isFile()) throw new Error("Expected a regular file.");
        if (stats.size > MAX_READ_BYTES) throw new Error(`File exceeds the ${MAX_READ_BYTES}-byte read limit.`);
        return await use(file, stats);
    } finally {
        await file.close();
    }
}

async function readFileBounded(target) {
    return withBoundedFile(target, async (file, stats) => {
        const buffer = Buffer.allocUnsafe(stats.size + 1);
        let read = 0;
        while (read < buffer.length) {
            const next = await file.read(buffer, read, buffer.length - read, read);
            if (next.bytesRead === 0) return { buffer: buffer.subarray(0, read), stats };
            read += next.bytesRead;
        }
        throw new Error("File changed while it was being read; try again.");
    });
}

async function* linesFrom(file) {
    const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
    const buffer = Buffer.allocUnsafe(16 * 1024);
    let position = 0;
    let line = "";
    for (;;) {
        const { bytesRead } = await file.read(buffer, 0, Math.min(buffer.length, MAX_READ_BYTES + 1 - position), position);
        if (!bytesRead) break;
        position += bytesRead;
        if (position > MAX_READ_BYTES) throw new Error(`File exceeds the ${MAX_READ_BYTES}-byte read limit.`);
        const pieces = decoder.decode(buffer.subarray(0, bytesRead), { stream: true }).split("\n");
        line += pieces[0];
        for (let index = 1; index < pieces.length; index++) {
            yield line;
            line = pieces[index];
        }
    }
    yield line + decoder.decode();
}

async function withTextLines(target, probeBytes, use) {
    return withBoundedFile(target, async (file, stats) => {
        const probe = Buffer.alloc(Math.min(stats.size, probeBytes));
        let probed = 0;
        while (probed < probe.length) {
            const { bytesRead } = await file.read(probe, probed, probe.length - probed, probed);
            if (!bytesRead) break;
            probed += bytesRead;
        }
        const binary = probe.subarray(0, probed).includes(0);
        const result = await use({ stats, binary, lines: () => linesFrom(file) });
        const current = await file.stat();
        if (current.size !== stats.size || current.mtimeMs !== stats.mtimeMs || current.ctimeMs !== stats.ctimeMs) {
            throw new Error("File changed while it was being read; try again.");
        }
        return result;
    });
}

module.exports = { readFileBounded, withTextLines, MAX_READ_BYTES };
