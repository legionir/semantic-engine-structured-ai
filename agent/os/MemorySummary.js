"use strict";

const fs = require("fs");
const { FIELDS, memoryPath } = require("../persistence/MemoryRepository");

const SIZE_LIMIT = 1024 * 1024;
const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0);

function counts(memory) {
    return Object.fromEntries(FIELDS.map(field => [field, Array.isArray(memory[field]) ? memory[field].length : 0]));
}

async function summary(root) {
    const file = memoryPath(root);
    let candidate;
    try {
        candidate = await fs.promises.lstat(file);
    } catch (error) {
        if (error.code === "ENOENT") return { present: false, updatedAt: null, counts: counts({}) };
        throw error;
    }
    if (!candidate.isFile() || candidate.size > SIZE_LIMIT) throw new Error("Memory summary unavailable");
    const handle = await fs.promises.open(file, flags);
    try {
        const actual = await handle.stat();
        if (!actual.isFile() || actual.dev !== candidate.dev || actual.ino !== candidate.ino || actual.size > SIZE_LIMIT) throw new Error("Memory summary unavailable");
        const buffer = Buffer.alloc(actual.size + 1);
        let length = 0;
        while (length < buffer.length) {
            const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
            if (!bytesRead) break;
            length += bytesRead;
        }
        if (length !== actual.size) throw new Error("Memory summary unavailable");
        const memory = JSON.parse(buffer.toString("utf8", 0, length));
        if (!memory || typeof memory !== "object" || Array.isArray(memory)) throw new Error("Memory summary unavailable");
        const updated = typeof memory.updated_at === "string" && memory.updated_at.length <= 40 ? Date.parse(memory.updated_at) : NaN;
        return { present: true, updatedAt: Number.isFinite(updated) ? new Date(updated).toISOString() : null, counts: counts(memory) };
    } finally {
        await handle.close();
    }
}

module.exports = { summary };
