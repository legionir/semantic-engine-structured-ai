"use strict";

/*
|--------------------------------------------------------------------------
| Action Risk (roadmap P2-03)
|--------------------------------------------------------------------------
|
| Every evaluated call gets a risk level, low, medium or high, from rules
| only (no model call):
|
|   - a command (terminal_exec, process_start, process_write) keeps the
|     level CommandRisk gave it;
|   - deleting files, pushing commits, undoing a checkpoint, managing MCP
|     servers and an MCP tool that declares destructiveHint are high;
|   - other writes (files, git, processes, network, MCP calls) are medium;
|   - inspection is low.
|
| APPROVAL_RISK_THRESHOLD decides which levels still ask a person:
|   all     every call that needs approval asks (the historical behaviour)
|   medium  medium and high ask, low is approved by the rules
|   high    only high asks; low and medium are approved by the rules
| Some approvals are never skipped, whatever their level: the operator
| asked for every MCP call (MCP_APPROVAL=always), a restricted MCP server,
| writes that leave the run's own project, and scheduled-job changes.
|--------------------------------------------------------------------------
*/

const LEVEL = Object.freeze({ low: 0, medium: 1, high: 2 });

const HIGH_TOOLS = Object.freeze({
    fs_delete: "deletes files",
    git_push: "publishes commits to a remote",
    checkpoint_undo: "restores files from a checkpoint",
    mcp_add: "adds an MCP server",
    mcp_remove: "removes an MCP server",
    mcp_build: "builds and runs an MCP server",
    schedule_create: "runs a task later with nobody watching",
    schedule_delete: "deletes a scheduled job"
});

const LOW_TOOLS = new Set(["git_status", "git_diff", "git_log", "process_read", "process_list", "process_resize"]);

const WRITE_GROUPS = new Set(["filesystem.write", "process", "git", "network", "mcp.call", "mcp.manage"]);

/* approvals the operator wants asked every time, whatever the level */
const ALWAYS_ASK = new Set(["mcp_approval_always", "mcp_restricted_server", "cross_project_write", "multi_project_write", "plan_mode", "schedule_changes"]);


function rateAction(evaluation) {

    const { tool, groups = [], rule, risk, risk_reason: riskReason } = evaluation || {};

    if (risk && LEVEL[risk] !== undefined) return { risk, risk_reason: riskReason || null };
    if (rule === "mcp_destructive_hint") return { risk: "high", risk_reason: "the MCP tool declares destructiveHint=true" };
    if (HIGH_TOOLS[tool]) return { risk: "high", risk_reason: HIGH_TOOLS[tool] };
    if (LOW_TOOLS.has(tool)) return { risk: "low", risk_reason: "inspection only" };

    const namespaced = typeof tool === "string" && tool.startsWith("mcp__");

    if (namespaced || groups.some(group => WRITE_GROUPS.has(group))) {
        return { risk: "medium", risk_reason: namespaced ? "calls an MCP tool" : "changes the workspace or reaches outside it" };
    }

    return { risk: "low", risk_reason: "inspection only" };
}


/* true when the level is below the threshold and the rule may be skipped */
function approvedByRisk(evaluation, threshold) {

    if (!evaluation || !["medium", "high"].includes(threshold)) return false;
    if (ALWAYS_ASK.has(evaluation.rule)) return false;

    const level = LEVEL[evaluation.risk];

    return level !== undefined && level < LEVEL[threshold];
}


/*
| P5-07: a scheduled job runs with nobody watching, so it carries its own
| approval policy { mode, threshold }: below the threshold the rules
| approve; above it, mode "auto" approves and "deny" refuses ("prompt"
| asks the console as usual). An approval that must always be asked is
| refused under "auto" too: nobody is there to ask.
| Returns { approved, mode } or null to ask as usual.
*/
function automaticAnswer(evaluation, { threshold, runPolicy } = {}) {

    const policy = runPolicy && typeof runPolicy === "object" ? runPolicy : null;

    if (approvedByRisk(evaluation, policy?.threshold || threshold)) return { approved: true, mode: "risk" };
    if (policy?.mode === "auto") return ALWAYS_ASK.has(evaluation.rule) ? { approved: false, mode: "job deny" } : { approved: true, mode: "job auto" };
    if (policy?.mode === "deny") return { approved: false, mode: "job deny" };

    return null;
}


module.exports = { rateAction, approvedByRisk, automaticAnswer };
