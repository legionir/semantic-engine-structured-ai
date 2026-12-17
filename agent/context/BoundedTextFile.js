"use strict";

const fs = require("node:fs");
const { assertPathSafeInRoot } = require("./WorkspaceBoundary");

// The root must be canonical. Do not read special files or follow symlinks.
function readBoundedText(root, file, maxBytes) {
    assertPathSafeInRoot(root, file, { rejectSymlinks: true });
    if (!fs.lstatSync(file).isFile()) return null;

    const { O_RDONLY, O_NOFOLLOW = 0, O_NONBLOCK = 0 } = fs.constants;
    const fd = fs.openSync(file, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
    try {
        const opened = fs.fstatSync(fd);
        assertPathSafeInRoot(root, file, { rejectSymlinks: true });
        const current = fs.lstatSync(file);
        if (!opened.isFile() || opened.dev !== current.dev || opened.ino !== current.ino) return null;

        const buffer = Buffer.alloc(maxBytes + 1);
        let length = 0;
        while (length < buffer.length) {
            const count = fs.readSync(fd, buffer, length, buffer.length - length, null);
            if (count === 0) break;
            length += count;
        }
        return {
            text: buffer.subarray(0, Math.min(maxBytes, length)).toString("utf8"),
            truncated: length > maxBytes
        };
    } finally {
        fs.closeSync(fd);
    }
}

module.exports = { readBoundedText };
