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
    }
];
