"use strict";

/*
| Named providers and the per-layer fallback lists (plan phase 2).
| Kept apart from 01.js so that file stays under the 500-line rule.
*/

module.exports = [
    {
        "key": "PROVIDERS",
        "group": "endpoint",
        "type": "string",
        "default": "",
        "description": "JSON list of named providers a layer may point at: [{id, type, baseUrl, apiKey, region?, apiVersion?, maxTokens?, idleTimeoutMs?, streamUsage?}]. ids are unique [a-z0-9_-]; type is an adapter from the provider registry; apiKey is only a ${secret:NAME} reference. maxTokens caps the output a request to this endpoint asks for (below MAX_RESPONSE_TOKENS); idleTimeoutMs replaces MODEL_IDLE_TIMEOUT_MS for it; streamUsage on|off|auto sends stream_options.include_usage (auto: hosts known to accept it). A layer model written as id/model (Provider/Model) selects one. Locked for project files."
    },
    {
        "key": "PROVIDER_RPM_OVERRIDES",
        "group": "endpoint",
        "type": "string",
        "default": "{\"api.hyperapi.cloud\":15}",
        "description": "JSON map of endpoint hostnames to requests per minute. Host-specific limits apply to every role and are shared across agents; role-specific ENDPOINT_<ROLE>_RPM takes precedence, then this map, then PROVIDER_RPM."
    },
    {
        "key": "PROVIDER_RPM",
        "group": "endpoint",
        "type": "number",
        "default": 0,
        "min": 0,
        "max": 10000,
        "description": "Client-side rate limit: maximum model requests per minute per endpoint, spaced evenly; a 429 with Retry-After additionally blocks that endpoint for the requested interval. 0 disables the limiter."
    },
    {
        "key": "ENDPOINT_MAIN_RPM",
        "group": "endpoint.main",
        "type": "number",
        "default": 0,
        "min": 0,
        "max": 10000,
        "description": "Requests per minute for the root orchestrator's endpoint. 0 inherits PROVIDER_RPM."
    },
    {
        "key": "ENDPOINT_L1_RPM",
        "group": "endpoint.l1",
        "type": "number",
        "default": 0,
        "min": 0,
        "max": 10000,
        "description": "Requests per minute for depth-1 endpoints. 0 inherits PROVIDER_RPM."
    },
    {
        "key": "ENDPOINT_L2_RPM",
        "group": "endpoint.l2",
        "type": "number",
        "default": 0,
        "min": 0,
        "max": 10000,
        "description": "Requests per minute for depth-2 endpoints. 0 inherits PROVIDER_RPM."
    },
    {
        "key": "ENDPOINT_L3_RPM",
        "group": "endpoint.l3",
        "type": "number",
        "default": 0,
        "min": 0,
        "max": 10000,
        "description": "Requests per minute for depth-3 endpoints. 0 inherits PROVIDER_RPM."
    },
    {
        "key": "ENDPOINT_SUMMARY_RPM",
        "group": "endpoint.summary",
        "type": "number",
        "default": 0,
        "min": 0,
        "max": 10000,
        "description": "Requests per minute for the summariser's endpoint. 0 inherits PROVIDER_RPM."
    },
    {
        "key": "ENDPOINT_MAIN_FALLBACKS",
        "group": "endpoint.main",
        "type": "string",
        "default": "",
        "secret": true,
        "description": "JSON list of provider specs or Provider/Model refs tried in order when the root orchestrator's request fails with 429 or a 5xx. Empty uses PROVIDER_FALLBACKS."
    },
    {
        "key": "ENDPOINT_L1_FALLBACKS",
        "group": "endpoint.l1",
        "type": "string",
        "default": "",
        "secret": true,
        "description": "JSON list of provider specs or Provider/Model refs tried in order when a depth-1 request fails with 429 or a 5xx. Empty uses PROVIDER_FALLBACKS."
    },
    {
        "key": "ENDPOINT_L2_FALLBACKS",
        "group": "endpoint.l2",
        "type": "string",
        "default": "",
        "secret": true,
        "description": "JSON list of provider specs or Provider/Model refs tried in order when a depth-2 request fails with 429 or a 5xx. Empty uses PROVIDER_FALLBACKS."
    },
    {
        "key": "ENDPOINT_L3_FALLBACKS",
        "group": "endpoint.l3",
        "type": "string",
        "default": "",
        "secret": true,
        "description": "JSON list of provider specs or Provider/Model refs tried in order when a depth-3 request fails with 429 or a 5xx. Empty uses PROVIDER_FALLBACKS."
    },
    {
        "key": "ENDPOINT_SUMMARY_FALLBACKS",
        "group": "endpoint.summary",
        "type": "string",
        "default": "",
        "secret": true,
        "description": "JSON list of provider specs or Provider/Model refs tried in order when the summariser's request fails with 429 or a 5xx. Empty uses PROVIDER_FALLBACKS."
    },
    ...["MAIN", "L1", "L2", "L3", "SUMMARY"].map(role => ({
        key: `ENDPOINT_${role}_MODEL_CHAIN`,
        group: `endpoint.${role.toLowerCase()}`,
        type: "string",
        format: "layer-model-chain",
        default: "",
        description: "Ordered provider/model refs for this layer (up to 10). An empty list uses the existing model settings."
    }))
];
