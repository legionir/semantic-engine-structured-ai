"use strict";

const fs = require("fs");

/* Check the opened inode and read at most one byte beyond the caller's limit. */
module.exports = projectPath => function readProjectFile(root, relative, maxBytes) {
    const target = projectPath(root, relative);
    const fd = fs.openSync(target, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0));
    try {
        const stat = fs.fstatSync(fd);
        const current = fs.lstatSync(projectPath(root, relative));
        if (!stat.isFile() || !current.isFile() || stat.dev !== current.dev || stat.ino !== current.ino) {
            throw new Error("The project file changed or is not a regular file");
        }
        if (stat.size > maxBytes) return { size: stat.size, bytes: null };
        const buffer = Buffer.allocUnsafe(Math.min(stat.size + 1, maxBytes + 1));
        let size = 0;
        while (size < buffer.length) {
            const count = fs.readSync(fd, buffer, size, buffer.length - size, size);
            if (!count) break;
            size += count;
        }
        return { size, bytes: size > maxBytes ? null : buffer.subarray(0, size) };
    } finally {
        fs.closeSync(fd);
    }
};
