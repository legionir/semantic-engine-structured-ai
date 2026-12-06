"use strict";

const ctx = require("./context");

function normalize(delegation) {

    if (!delegation || !ctx.isRegisteredAgent(delegation.agent)) {
        return [];
    }

    const droppedFields = ["persona", "skills", "tools"].filter(
        field => Object.prototype.hasOwnProperty.call(delegation, field) &&
            delegation[field] !== null
    );

    delegation.persona = null;
    delegation.skills = null;
    delegation.tools = null;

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

module.exports = { normalize };
