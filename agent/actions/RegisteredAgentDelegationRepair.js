"use strict";

const ctx = require("./context");

function normalize(delegation) {

    if (!delegation || !ctx.isRegisteredAgent(delegation.agent)) {
        return [];
    }

    delegation.agent = delegation.agent.trim();

    const droppedFields = [];

    for (const field of ["persona", "skills", "tools"]) {
        const value = delegation[field];

        if (value === undefined) {
            delegation[field] = null;
            continue;
        }

        if (
            value !== null &&
            !(Array.isArray(value) && value.length === 0)
        ) {
            delegation[field] = null;
            droppedFields.push(field);
        }
    }

    if (droppedFields.length > 0) {

        ctx.events.emit("response:repaired", {
            repair: "registered_agent_delegation",
            agent: delegation.agent,
            dropped_fields: droppedFields
        });

        ctx.logLine(
            null,
            `Normalized registered-agent delegation "${delegation.agent}", ignoring supplied ${droppedFields.join(", ")}.`
        );
    }

    return droppedFields;
}

function normalizeAction(parsed) {

    const action = parsed?.structured;

    if (action?.action !== "delegate" || !Array.isArray(action.delegations)) {
        return false;
    }

    const before = JSON.stringify(action);

    for (const delegation of action.delegations) {
        normalize(delegation);
    }

    const after = JSON.stringify(action);

    if (after !== before && parsed.message) {
        parsed.message.content = after;
    }

    return after !== before;
}


module.exports = { normalize, normalizeAction };
