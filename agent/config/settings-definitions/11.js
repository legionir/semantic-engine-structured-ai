"use strict";

/* Agent OS deployment flags remain unavailable to settings APIs. "1"
   enables a flag; unrecognized former environment values still fail closed. */
function setting(key, description, defaultValue = "0") {
    return { key, group: "console", type: "string", default: defaultValue, fixed: true, deploymentOnly: true, description };
}

module.exports = [
    setting("AGENT_OS_DECLARATIVE_CATALOG", "Optional absolute path to the operator's private Agent OS catalog. Empty disables the catalog and its dependent views.", ""),
    setting("AGENT_OS_VALIDATOR_MAX_PARALLEL", "Per-daemon fixed manifest validation slots (1 to 4). Defaults to one; does not cap other processes.", "1"),
    setting("AGENT_OS_ENFORCE_LINUX_VALIDATOR_LIMITS", "Set to 1 to require fixed Linux kernel limits for the local manifest validator child."),
    setting("AGENT_OS_ENABLE_NOTES", "Set to 1 to enable operator-only Notes backed by the private catalog."),
    setting("AGENT_OS_ENABLE_PROJECT_VALIDATION_SUBMIT", "Set to 1 to enable Linux-only operator admission of project static manifest checks to the existing private catalog queue."),
    setting("AGENT_OS_ENABLE_DESKTOP_THEMES", "Set to 1 to enable private local themes in single-owner, password-required Console mode."),
    setting("AGENT_OS_ENABLE_OWNER_DESKTOP", "Set to 1 only on a single-owner installation with password-required Console mode and a password known only to its owner."),
    setting("AGENT_OS_OBSERVE_PROJECT_ADMISSION", "Set to 1 for internal aggregate Console project admission counters. No dispatch, storage, or external reporting."),
    setting("AGENT_OS_LEGACY_WIDGET_ADAPTER", "Set to 0 after migrating Desktop widgets to stop the Desktop compatibility adapter. The existing Home dashboard and its widget files are not changed.", "1")
];
