"use strict";

const { execFile } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { promisify } = require("node:util");
const { ProcessEnvironment } = require("../../../agent");

const exec = promisify(execFile);
const unavailable = "Windows archive folder extraction needs the built-in Windows PowerShell. No files were published.";

// Fixed program, invoked without profiles or shell argument expansion. The
// paths are data in a minimal environment. Reject redirected directories again
// in the child, close to the move. Directory.Move is a same-volume OS move;
// unlike Node's Windows rename, it will not replace an occupied name.
const program = [
    "$ErrorActionPreference = 'Stop'",
    "if ($ExecutionContext.SessionState.LanguageMode -ne 'FullLanguage') { exit 15 }",
    "function CheckDirectoryChain([string]$p) { while ($p) { $a = [IO.File]::GetAttributes($p); if (($a -band [IO.FileAttributes]::ReparsePoint) -or -not ($a -band [IO.FileAttributes]::Directory)) { throw 'Unsafe directory' }; $p = [IO.Path]::GetDirectoryName($p) } }",
    "try { CheckDirectoryChain $env:STRUCTURED_ARCHIVE_SOURCE; CheckDirectoryChain ([IO.Path]::GetDirectoryName($env:STRUCTURED_ARCHIVE_DESTINATION)) } catch { exit 12 }",
    "try { [IO.Directory]::Move($env:STRUCTURED_ARCHIVE_SOURCE, $env:STRUCTURED_ARCHIVE_DESTINATION); exit 0 } catch { $e = $_.Exception; while ($e.InnerException) { $e = $e.InnerException }; if ($e.HResult -eq -2147024816 -or $e.HResult -eq -2147024713) { exit 13 }; exit 14 }"
].join("; ");

function refusal(status, message) {
    return Object.assign(new Error(message), { status });
}

function localWindowsPath(value) {
    if (typeof value !== "string" || !/^[A-Za-z]:\\/.test(value)) return false;
    return value.slice(3).split("\\").every(part => !part || (!/[. ]$/.test(part) && !/[<>:"|?*\x00-\x1f]/.test(part)));
}

async function publishWindowsDirectory(source, destination) {
    const systemRoot = ProcessEnvironment.read("SystemRoot");
    if (!localWindowsPath(systemRoot)) throw refusal(503, unavailable);
    if (!localWindowsPath(source) || !localWindowsPath(destination) ||
        source.slice(0, 2).toLowerCase() !== destination.slice(0, 2).toLowerCase()) {
        throw refusal(400, "Windows archive folders require ordinary local paths on the same drive.");
    }

    const system = path.win32.join(systemRoot, "System32");
    const executable = path.win32.join(system, "WindowsPowerShell", "v1.0", "powershell.exe");
    const identity = fs.lstatSync(source, { bigint: true });
    if (!identity.isDirectory() || !identity.ino) throw refusal(409, "Cannot confirm the staged archive folder.");
    const moved = () => {
        const output = fs.lstatSync(destination, { bigint: true, throwIfNoEntry: false });
        return output?.isDirectory() && output.ino === identity.ino && output.dev === identity.dev &&
            !fs.lstatSync(source, { throwIfNoEntry: false });
    };

    try {
        await exec(executable, ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", program], {
            cwd: system,
            env: { SystemRoot: systemRoot, WINDIR: systemRoot, STRUCTURED_ARCHIVE_SOURCE: source, STRUCTURED_ARCHIVE_DESTINATION: destination },
            windowsHide: true, timeout: 10000, maxBuffer: 16 * 1024
        });
    } catch (error) {
        if (error.code === "ENOENT" || error.code === "EACCES" || error.code === "EPERM" || error.code === 15) throw refusal(503, unavailable);
        if (error.code === 12) throw refusal(409, "The Windows archive staging or destination folder could not be checked.");
        if (error.code === 13) throw refusal(409, "The archive destination already exists. Try extracting again.");
        if (error.code === 14) throw refusal(403, "Windows could not move the completed archive folder. Check permissions and whether the folder is in use.");
        // A stopped child may have finished the OS move before it could reply.
        // Never delete or retry the destination. Recognize only our own move.
        if (error.killed && moved()) return;
        if (error.killed) throw refusal(503, "Windows archive publication did not finish in time. Check the destination before retrying.");
        throw refusal(503, "Windows PowerShell could not confirm archive publication. Check the destination before retrying.");
    }
    if (!moved()) throw refusal(409, "The Windows archive destination changed and could not be verified.");
}

module.exports = publishWindowsDirectory;
