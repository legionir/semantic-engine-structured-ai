"use strict";

// Unmounted installer-side verifier for the fixed Linux read capsule. An
// expected SHA comes only from a separately reviewed deployment artifact.
const fs = require("node:fs");
const { createHash } = require("node:crypto");
const { readInLinuxSandbox } = require("./AppReadSandbox");

const IMAGE = "/usr/libexec/agent-os/app-root-reader";
const directories = ["/usr", "/usr/libexec", "/usr/libexec/agent-os"];
const imageLimit = 8 * 1024 * 1024;
const hex = /^[a-f0-9]{64}(?![\s\S])/;
const failure = () => new Error("The fixed reviewed App reader image was not available. Nothing was launched.");
const denied = () => ({ outcome: "denied" });
const stamp = info => [info.dev, info.ino, info.uid, info.mode, info.nlink, info.size, info.mtimeNs, info.ctimeNs].join(":");

function usableImage(info) {
    return info.isFile() && info.uid === 0n && info.nlink === 1n && (info.mode & 0o6222n) === 0n && (info.mode & 0o111n) !== 0n &&
        info.size > 0n && info.size <= BigInt(imageLimit);
}

function checkedImageDigest(fd) {
    const first = fs.fstatSync(fd, { bigint: true });
    if (!usableImage(first)) throw failure();
    const bytes = Buffer.alloc(Number(first.size) + 1);
    let length = 0;
    while (length < bytes.length) {
        const count = fs.readSync(fd, bytes, length, bytes.length - length, length);
        if (!count) break;
        length += count;
    }
    if (BigInt(length) !== first.size || stamp(first) !== stamp(fs.fstatSync(fd, { bigint: true }))) throw failure();
    return { digest: createHash("sha256").update(bytes.subarray(0, length)).digest("hex"), stamp: stamp(first) };
}

function openReviewedAppReader(expectedDigest) {
    if (process.platform !== "linux" || process.arch !== "x64" || process.geteuid() === 0 || typeof AbortSignal.any !== "function" ||
        typeof expectedDigest !== "string" || !hex.test(expectedDigest)) throw failure();
    let imageFd;
    try {
        for (const directory of directories) {
            const info = fs.lstatSync(directory);
            if (!info.isDirectory() || info.uid !== 0 || (info.mode & 0o022)) throw failure();
        }
        const listed = fs.lstatSync(IMAGE, { bigint: true });
        if (!usableImage(listed)) throw failure();
        imageFd = fs.openSync(IMAGE, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
        const checked = checkedImageDigest(imageFd);
        if (checked.digest !== expectedDigest || checked.stamp !== stamp(listed)) throw failure();
        const revoked = new AbortController();
        return Object.freeze({
            async read(rootFd, label, signal) {
                if (revoked.signal.aborted || !(signal instanceof AbortSignal) || signal.aborted) return denied();
                try {
                    if (stamp(fs.lstatSync(IMAGE, { bigint: true })) !== checked.stamp || stamp(fs.fstatSync(imageFd, { bigint: true })) !== checked.stamp) return denied();
                    return await readInLinuxSandbox(rootFd, imageFd, label, AbortSignal.any([revoked.signal, signal]));
                } catch { return denied(); }
            },
            close() {
                if (revoked.signal.aborted) return;
                revoked.abort();
                fs.closeSync(imageFd);
            }
        });
    } catch {
        if (imageFd !== undefined) fs.closeSync(imageFd);
        throw failure();
    }
}

module.exports = { openReviewedAppReader, usableImage };
