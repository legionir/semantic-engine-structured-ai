"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const settings = require("../config");
const { ContractError } = require("./Contracts");

const program = "/usr/bin/prlimit";
const gate = "AGENT_OS_ENFORCE_LINUX_VALIDATOR_LIMITS";
const limits = Object.freeze({ addressSpaceMiB: 1536, cpuSeconds: 2, coreDumpBytes: 0 });
const bytes = limits.addressSpaceMiB * 1024 * 1024;
const requested = () => settings.get(gate) === "1";

// Only the system-owned limiter at the fixed path is eligible. Do not search
// PATH, use a repository tool, or accept a queue-controlled launcher.
function available() {
    if (process.platform !== "linux" || process.arch !== "x64" || process.versions.node.split(".")[0] !== "22" || !path.isAbsolute(process.execPath)) return false;
    try {
        for (const name of ["/usr", "/usr/bin", program]) {
            const info = fs.lstatSync(name);
            if (info.uid !== 0 || (info.mode & 0o6022)) return false;
            if (name === program ? !info.isFile() || !(info.mode & 0o111) : !info.isDirectory()) return false;
        }
        return true;
    } catch { return false; }
}

function workerResourcePolicy() {
    const enabled = requested();
    if (!enabled) return { mode: "v8-and-deadline", kernelLimits: null };
    return { mode: available() ? "linux-prlimit-requested" : "linux-prlimit-unavailable", kernelLimits: limits };
}

let checked = false;

function workerLaunch(kernelFreeArgs, entry) {
    if (!requested()) return { execArgv: [...kernelFreeArgs] };
    const unsupported = () => new ContractError("OS_WORKER_KERNEL_LIMITS_UNAVAILABLE", "The requested Linux x64 Node 22 validator limits could not start through trusted system prlimit. No task was claimed.");
    if (!available()) throw unsupported();
    const launch = { execPath: program, execArgv: [`--as=${bytes}:${bytes}`, `--cpu=${limits.cpuSeconds}:${limits.cpuSeconds}`,
        `--core=${limits.coreDumpBytes}:${limits.coreDumpBytes}`, "--", process.execPath, ...kernelFreeArgs] };
    if (!checked) {
        // Start the fixed entry once without IPC or data. Its dependency load
        // must succeed at these exact limits before the first claim. A more
        // restrictive inherited hard limit can prevent the wrapper starting.
        const ready = spawnSync(program, [...launch.execArgv, entry], { cwd: path.dirname(entry), env: {}, stdio: "ignore", timeout: 2500, killSignal: "SIGKILL" });
        if (ready.error || ready.status !== 0) throw unsupported();
        checked = true;
    }
    return launch;
}

module.exports = { workerLaunch, workerResourcePolicy };
