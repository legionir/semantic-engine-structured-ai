"use strict";

const fs = require("node:fs");
const path = require("node:path");

const bytesPerDay = 64 * 1024;
const days = 3;
const maxRows = 200;
const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0);

function readTail(file) {
    if (!fs.existsSync(file) || !fs.lstatSync(file).isFile()) return [];
    const fd = fs.openSync(file, flags);
    try {
        const info = fs.fstatSync(fd);
        if (!info.isFile()) return [];
        const offset = Math.max(0, info.size - bytesPerDay);
        const buffer = Buffer.alloc(info.size - offset);
        let length = 0;
        while (length < buffer.length) {
            const read = fs.readSync(fd, buffer, length, buffer.length - length, offset + length);
            if (!read) break;
            length += read;
        }
        const lines = buffer.toString("utf8", 0, length).split("\n");
        if (offset) lines.shift(); // A byte window may start mid-record.
        const result = [];
        for (let i = lines.length - 1; i >= 0 && result.length < maxRows; i--) {
            if (!lines[i].trim()) continue;
            try {
                const event = JSON.parse(lines[i]);
                if (event && typeof event === "object" && !Array.isArray(event)) result.push(event);
            } catch {
                continue; // Ignore a malformed or in-flight append.
            }
        }
        return result;
    } finally { fs.closeSync(fd); }
}

function recentProjectEvents(directory, now = Date.now()) {
    const result = [];
    for (let i = 0; i < days && result.length < maxRows; i++) {
        const day = new Date(now - i * 86400000).toISOString().slice(0, 10);
        result.push(...readTail(path.join(directory, `${day}.jsonl`)).slice(0, maxRows - result.length));
    }
    return result;
}

module.exports = { recentProjectEvents };
