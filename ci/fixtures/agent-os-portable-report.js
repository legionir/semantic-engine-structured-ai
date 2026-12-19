"use strict";

// Portable process smoke report vocabulary; not a supported-platform matrix.
const checks = Object.freeze(["legacy-node-entry", "loopback-core-restart", "owned-worker-start-stop-restart", "unicode-and-space-fixture-paths",
    "exact-cli-task-attempt-correlation", "historical-worker-check-and-slots-after-worker-stop-and-core-restart", "claim-crash-retry", "verified-checkpoint-crash-recovery"]);
const excluded = Object.freeze(["host-service-control", "reboot", "windows-console-ctrl-c", "native-pty", "executable-app-sandbox",
    "agent-dispatch", "global-package-install", "full-ci"]);
const modes = Object.freeze({ linux: "graceful-sigterm; forced-crash-fixture", win32: "owned-process-forced-termination-only" });

module.exports = { checks, excluded, modes };
