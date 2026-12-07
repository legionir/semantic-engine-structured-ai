"use strict";

const ctx = require("./context");

const REGISTERED_FIELDS = ["persona", "skills", "tools"];


function normalizeRegisteredAgentDelegations(action) {

    if (action?.action !== "delegate" || !Array.isArray(action.delegations)) {
        return { action, repaired: [] };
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

    return {
        action: changed ? { ...action, delegations } : action,
        repaired
    };
}


module.exports = {
    normalizeRegisteredAgentDelegations
};
