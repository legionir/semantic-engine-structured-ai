"use strict";

/*
|--------------------------------------------------------------------------|
| Policy engine (split from registries.js)
|--------------------------------------------------------------------------|
|
| The Agent Profile decides which capabilities an agent has. The policy
| engine decides whether a particular call may run, and is the only place
| that can deny or escalate to approval — this file builds it and wires
| every decision to the audit log and the application log.
*/

const { PolicyEngine } = require("../policy");
const { recordAudit } = require("../policy/AuditLog");
const { logs } = require("../runtime/LogStore");
const events = require("../events");

module.exports = function createPolicyEngine({ policy, toolGroups, logLine }) {

    return new PolicyEngine({
        policy,

        toolGroups,

        onDecision: decision => {

            events.emit("policy:decision", decision);
            /* P2-04: refusals, approvals and high-risk calls go to the audit log */
            recordAudit(logs, decision);

            if (decision.decision === "allow") {
                return;
            }

            logLine(
                decision.agent,
                `Policy ${decision.decision} for ${
                    decision.tool
                }${
                    decision.approved === undefined
                        ? ""
                        : decision.approved
                            ? ` (approved, ${decision.approval_mode})`
                            : " (rejected)"
                }: ${decision.reason}`
            );
        }
    });
};
