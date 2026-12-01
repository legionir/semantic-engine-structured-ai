"use strict";

/*
| Whether a process is still running. A zombie is not: in a container whose
| PID 1 does not reap orphans (a CI container job runs `tail -f`), a killed
| grandchild stays in the process table as <defunct> and kill(pid, 0) still
| succeeds, although nothing is running.
*/

const fs = require("fs");

function isProcessAlive(pid) {

    try {
        process.kill(pid, 0);
    } catch (error) {
        return error.code === "EPERM";
    }

    try {
        const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
        /* "pid (comm) S ...": the state follows the last ")" */
        return stat.slice(stat.lastIndexOf(")") + 2, stat.lastIndexOf(")") + 3) !== "Z";
    } catch {
        return process.platform !== "linux";
    }
}

module.exports = { isProcessAlive };
