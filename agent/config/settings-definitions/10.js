"use strict";

/*
| Per-agent model and temperature overrides (plan phase 4, item 38).
| Kept apart from 01.js so that file stays under the 500-line rule.
*/

module.exports = [
    {
        "key": "AGENT_OVERRIDES",
        "group": "endpoint",
        "type": "string",
        "default": "",
        "description": "JSON map of agent name → {model?, temperature?} overriding that agent's own values without touching agents.json: {\"code_analysis\": {\"model\": \"p2/gpt-4.1\", \"temperature\": 0.1}}. model accepts a Provider/Model reference; temperature is 0-2. Cleared by reset."
    },
    {
        key: "MAX_RUN_MS_PER_STEP",
        group: "runtime",
        type: "number",
        default: 180000,
        min: 1000,
        max: 3600000,
        description: "Additional run budget per pending or in-progress plan step. The configured MAX_RUN_MS remains the minimum."
    },
    {
        key: "MAX_RUN_MS_CAP",
        group: "runtime",
        type: "number",
        default: 3600000,
        min: 600000,
        max: 86400000,
        description: "Maximum adaptive run budget derived from the open plan size."
    }
];
