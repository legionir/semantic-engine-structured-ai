"use strict";

/*
|--------------------------------------------------------------------------
| Audit Log (roadmap P2-04)
|--------------------------------------------------------------------------
|
| Every call that mattered is written to the LogStore under the source
| "audit", so the log view's source filter shows them on their own:
|
|   - a refusal by policy (deny);
|   - a call that needed approval: approved by a person, by auto mode or
|     by the risk threshold, or rejected;
|   - any high-risk call, even one a rule allowed;
|   - a write or a command an external agent made over MCP.
|
| Each entry names who acted (the agent, or the external agent's token),
| the project, the tool, its risk level and the outcome.
|--------------------------------------------------------------------------
*/

function outcomeOf(decision) {

    if (decision.decision === "deny") return "refused";
    if (decision.approved === true) return "approved";
    if (decision.approved === false) return "rejected";
    return decision.decision === "allow" ? "allowed" : "pending";
}


function auditEntry(decision, { actor = null, outcome = null } = {}) {

    if (!decision || !decision.tool) return null;

    const asked = decision.decision === "require_approval" && decision.approved !== undefined;
    const notable = decision.decision === "deny" || asked || decision.risk === "high" || Boolean(actor);

    if (!notable) return null;

    const result = outcome || outcomeOf(decision);
    const by = decision.approval_mode ? ` (${decision.approval_mode})` : "";
    const who = actor || decision.agent || "agent";

    return {
        level: result === "refused" || result === "rejected" || result === "failed" ? "warn" : "info",
        message: `${who}: ${decision.tool} ${result}${by}${decision.risk ? `, ${decision.risk} risk` : ""}${decision.reason ? ` · ${decision.reason}` : ""}`,
        details: {
            actor: who,
            tool: decision.tool,
            project_id: decision.project_id || null,
            outcome: result,
            risk: decision.risk || null,
            rule: decision.rule || null,
            approval_mode: decision.approval_mode || null
        }
    };
}


/* writes the entry, if the decision deserves one; a log failure never fails the call */
function recordAudit(logs, decision, options) {

    const entry = auditEntry(decision, options);

    if (!entry || !logs || typeof logs.record !== "function") return null;

    try {
        return logs.record(entry.level, "audit", entry.message, entry.details);
    } catch {
        return null;
    }
}


module.exports = { auditEntry, recordAudit };
