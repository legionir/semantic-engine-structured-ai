"use strict";

// Unmounted Linux x64 launch candidate for a fixed, reviewed native reader.
// Never pass an App executable, user path or browsable project root here.
const fs = require("node:fs");
const { spawn } = require("node:child_process");
const { isAppOwnedReadLabel } = require("./AppOwnedReadPolicy");

const bwrap = "/usr/bin/bwrap";
const limits = Object.freeze({ wallMs: 2500, bytes: 64 * 1024 });
const denied = () => ({ outcome: "denied" });

function launchArguments(label) {
    if (!isAppOwnedReadLabel(label)) throw new TypeError("Expected one logical App read label.");
    return ["--unshare-user", "--disable-userns", "--unshare-pid", "--unshare-net", "--unshare-ipc", "--unshare-uts", "--unshare-cgroup",
        "--cap-drop", "ALL", "--clearenv", "--new-session", "--die-with-parent",
        "--ro-bind-fd", "3", "/owned", "--ro-bind-fd", "4", "/reader",
        "--proc", "/proc", "--remount-ro", "/proc", "--remount-ro", "/", "--chdir", "/",
        "--", "/reader", label];
}

function ready(rootFd, imageFd) {
    if (process.platform !== "linux" || process.arch !== "x64" || process.geteuid() === 0 ||
        !Number.isInteger(rootFd) || !Number.isInteger(imageFd) || rootFd < 3 || imageFd < 3 || rootFd === imageFd) return false;
    try {
        for (const directory of ["/usr", "/usr/bin"]) {
            const item = fs.lstatSync(directory);
            if (!item.isDirectory() || item.uid !== 0 || (item.mode & 0o022)) return false;
        }
        const program = fs.lstatSync(bwrap), root = fs.fstatSync(rootFd), image = fs.fstatSync(imageFd);
        return program.isFile() && program.uid === 0 && !(program.mode & 0o6022) && Boolean(program.mode & 0o111) &&
            root.isDirectory() && root.uid === process.geteuid() && !(root.mode & 0o077) &&
            image.isFile() && (image.uid === 0 || image.uid === process.geteuid()) && image.nlink === 1 &&
            Boolean(image.mode & 0o100) && !(image.mode & 0o6222);
    } catch { return false; }
}

// Root and image authority must come from the future isolated launcher.
// This function does not verify an App identity, catalog grant, image hash or
// immutability. The descriptors must be checked and held by its trusted owner.
async function readInLinuxSandbox(rootFd, imageFd, label, signal) {
    if (!(signal instanceof AbortSignal) || signal.aborted || !ready(rootFd, imageFd) || !isAppOwnedReadLabel(label)) return denied();
    let child;
    try {
        child = spawn(bwrap, launchArguments(label), { cwd: "/", env: {}, shell: false,
            stdio: ["ignore", "pipe", "pipe", rootFd, imageFd] });
    } catch { return denied(); }
    return new Promise(resolve => {
        const chunks = [];
        let stopped = false, bad = false, length = 0;
        function stop() { stopped = true; if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL"); }
        const timer = setTimeout(stop, limits.wallMs);
        timer.unref();
        signal.addEventListener("abort", stop, { once: true });
        if (signal.aborted) stop();
        child.on("error", () => { bad = true; });
        child.stderr.on("data", () => { bad = true; });
        child.stdout.on("data", chunk => {
            length += chunk.length;
            if (length > limits.bytes + 1) stop();
            else if (!stopped) chunks.push(chunk);
        });
        child.once("close", (status, terminalSignal) => {
            clearTimeout(timer);
            signal.removeEventListener("abort", stop);
            if (bad || stopped || signal.aborted || terminalSignal) return resolve(denied());
            const body = Buffer.concat(chunks, length);
            if (status === 0 && body[0] === 0x52) return resolve({ outcome: "read", bytes: body.subarray(1) });
            if (status === 3 && length === 1 && body[0] === 0x4d) return resolve({ outcome: "missing" });
            return resolve(denied());
        });
    });
}

module.exports = { launchArguments, readInLinuxSandbox };
