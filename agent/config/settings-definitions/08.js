"use strict";

/* Hardening and efficiency settings (docs/audit-remediation-plan.md). */

module.exports = [
    {
        "key": "GIT_RUN_REPO_HOOKS",
        "group": "tools",
        "type": "boolean",
        "default": false,
        "description": "Let the repository's own git hooks (pre-commit, post-checkout, ...) run when the agent commits or checks out. Off by default: hooks live in files the agent can change and run outside the sandbox."
    },
    {
        "key": "GIT_TRUSTED_FILTERS",
        "group": "tools",
        "type": "string",
        "default": "",
        "description": "Comma-separated filter/diff driver names from the repository's own git config that the agent's git may run (git-lfs and git-crypt with standard commands always run). Any other locally configured filter, merge driver or program is switched off for the agent's git commands."
    }
];
