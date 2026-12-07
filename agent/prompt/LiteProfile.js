"use strict";

/*
|---------------------------------------------------------------------------
| Lite profile (plan P1)
|---------------------------------------------------------------------------
|
| AGENT_PROFILE=lite is for small and local models, where an 80 KB first
| request is most of the context window and most of the latency. The main
| agent gets a compact set of core tools. L1 specialists can use the same
| compact set, but only tools already granted by that specialist's own
| definition remain available.
|
| The full profile (the default) is unchanged.
|---------------------------------------------------------------------------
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


/* Apply the compact profile without expanding the agent's capabilities. */
function applyToAgentProfile(definition, role) {

    if (role !== "L1" || !isLite(role) || !definition) {
        return definition;
    }

    const grants = Array.isArray(definition.tools) ? definition.tools : [];
    const wildcard = grants.includes("*");

    return {
        ...definition,
        tools: LITE_TOOLS.filter(name => wildcard || grants.includes(name)),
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
