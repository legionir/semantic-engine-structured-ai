"use strict";

/* Explicit allowlist: adding a tool to an ordinary policy group must not
   grant it access in plan mode. The plan itself is run bookkeeping. */
const PLAN_TOOLS = new Set([
    "fs_read", "fs_read_many", "fs_list", "fs_tree", "fs_stat", "fs_info", "fs_roots",
    "search_start", "search_get", "search_list", "search_stop",
    "git_status", "git_diff", "git_log",
    "runtime_stats", "plan_get", "plan_set", "plan_update",
    "memory_get", "archive_search", "archive_get",
    "mcp_servers", "mcp_tools", "mcp_search_tools",
    "dashboard_widgets", "schedule_list"
]);

const REASON = "plan mode: the plan has not been approved yet, so nothing in the project may change. Finish the plan (plan_set) and give it as the final answer; the operator approves or revises it.";

function planModeRefusal(toolName, args = {}) {
    if (PLAN_TOOLS.has(toolName)) return null;
    if ((toolName === "git_branch" || toolName === "git_worktree") && args?.action === "list") return null;

    // Neither command classification nor a remote read-only hint enforces
    // read-only execution. Do not dispatch arbitrary commands or MCP calls.
    return REASON;
}

function isPlanModeRun(run) {
    return run?.planMode === true;
}

module.exports = { planModeRefusal, isPlanModeRun };
