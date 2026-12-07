"use strict";

const ctx = require("./context");

const REGISTERED_FIELDS = ["persona", "skills", "tools"];


function normalizeRegisteredAgentDelegations(action) {

    if (action?.action !== "delegate" || !Array.isArray(action.delegations)) {
        return action;
    }

    const repaired = [];
    let changed = false;

    const delegations = action.delegations.map((delegation, index) => {

        if (
            !delegation ||
            typeof delegation !== "object" ||
            Array.isArray(delegation) ||
            !ctx.isRegisteredAgent(delegation.agent)
        ) {
            return delegation;
        }

        const normalized = { ...delegation };
        const ignored = [];

        for (const field of REGISTERED_FIELDS) {

            if (normalized[field] !== null) {
                if (Object.prototype.hasOwnProperty.call(normalized, field)) {
                    ignored.push(field);
                } else {
                    ignored.push(`${field} (missing)`);
                }

                normalized[field] = null;
            }
        }

        if (ignored.length === 0) {
            return delegation;
        }

        changed = true;
        repaired.push({
            repair: "registered_agent_delegation",
            agent: delegation.agent,
            delegation_index: index,
            ignored
        });

        return normalized;
    });

    if (!changed) {
        return action;
    }

    for (const repair of repaired) {
        ctx.events.emit("response:repaired", repair);
        ctx.logLine(
            null,
            `Normalized registered-agent delegation to "${repair.agent}": ${repair.ignored.join(", ")}. The registered profile already defines persona, skills and tools.`
        );
    }

    return { ...action, delegations };
}


module.exports = {
    normalizeRegisteredAgentDelegations
};
