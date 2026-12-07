"use strict";

/*
|--------------------------------------------------------------------------
| Lite profile (plan P1)
|--------------------------------------------------------------------------
|
| AGENT_PROFILE=lite is for small and local models, where an 80 KB first
| request is most of the context window and most of the latency. The main
| agent gets:
|
|   - twelve tools: read, list, write, edit, patch, run a command (which is
|     also how it searches), git status/diff, the plan and skill_get;
|   - one short system prompt (system_prompt_lite.txt) instead of the
|     orchestrator prompt and the execution rules;
|   - no skill index (skill_get's description names the skills), no
|     personas and no agents: delegation is off;
|   - no response_format schema: the tools travel as native tool
|     declarations, and the reader accepts native calls, the action JSON
|     and a plain-text final answer (plan P3).
|
| The full profile (the default) is unchanged.
|--------------------------------------------------------------------------
*/

const settings = require("../config");

const LITE_TOOLS = Object.freeze([
    "fs_read",
    "fs_list",
    "fs_write",
    "fs_edit",
    "apply_patch",
    "terminal_exec",
    "git_status",
    "git_diff",
    "plan_get",
    "plan_set",
    "plan_update",
    "skill_get"
]);


function isLite(role) {

    return settings.get("AGENT_PROFILE") === "lite" ||
        (role === "L1" && settings.get("ENDPOINT_L1_PROFILE") === "lite");
}


/* A depth-1 specialist can use the compact tool profile independently
   of the main orchestrator's profile. */
function applyToAgentProfile(definition, role) {

    if (role !== "L1" || !isLite(role) || !definition) {
        return definition;
    }

    return {
        ...definition,
        tools: [...LITE_TOOLS],
        skills: [],
        delegation: {
            ...(definition.delegation || {}),
            enabled: false,
            max_depth: 0,
            max_children: 0
        }
    };
}


/* The main agent's profile under lite: its own tool list and no
   delegation. Returned unchanged under the full profile. */
function applyToMainProfile(definition) {

    if (!isLite() || !definition) {
        return definition;
    }

    return {
        ...definition,
        tools: [...LITE_TOOLS],
        delegation: { ...(definition.delegation || {}), enabled: false }
    };
}


module.exports = { LITE_TOOLS, isLite, applyToAgentProfile, applyToMainProfile };
