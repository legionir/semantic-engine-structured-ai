"use strict";

module.exports = [
    {
        "key": "AGENT_BASE_URL",
        "group": "endpoint",
        "type": "string",
        "default": "",
        "description": "Base URL of an explicit OpenAI compatible endpoint for bare model names (no Provider/ prefix). There is no built-in default endpoint: leave empty when only named providers (PROVIDERS) are used."
    },
    {
        "key": "AGENT_API_KEY",
        "group": "endpoint",
        "type": "string",
        "default": "your-api-key",
        "secret": true,
        "description": "Bearer token sent with every request."
    },
    {
        "key": "AGENT_PROXY_URL",
        "group": "endpoint",
        "type": "string",
        "default": "",
        "format": "proxy-url",
        "description": "Optional outbound proxy for all LLM provider requests. Supports http://, socks5:// and socks5h://. A password in the URL is shown as ****; saving with **** keeps it. Changes apply to the next request."
    },
    {
        "key": "AGENT_CONSOLE_TOKEN",
        "group": "endpoint",
        "type": "string",
        "default": "",
        "secret": true,
        "description": "Bearer token for the web console control plane. Required for CLI token sign-in; in password mode an empty value generates an internal token."
    },
    {
        "key": "AGENT_CONSOLE_TOKENS",
        "group": "endpoint",
        "type": "string",
        "default": "",
        "secret": true,
        "description": "JSON map of extra console tokens to { allowedProjects, permissions }. The AGENT_CONSOLE_TOKEN itself remains a master token."
    },
    {
        "key": "AGENT_CONSOLE_PASSWORD_REQUIRED",
        "group": "endpoint",
        "type": "boolean",
        "default": false,
        "fixed": true,
        "description": "Require a password login before the web console UI is loaded. Configure AGENT_CONSOLE_PASSWORD and restart to change this."
    },
    {
        "key": "AGENT_CONSOLE_PASSWORD",
        "group": "endpoint",
        "type": "string",
        "default": "",
        "secret": true,
        "fixed": true,
        "description": "Password used by the web console login when AGENT_CONSOLE_PASSWORD_REQUIRED=true. Set through the environment and restart to change it."
    },
    {
        "key": "AGENT_TEMPERATURE",
        "group": "endpoint",
        "type": "number",
        "default": 0.2,
        "min": 0,
        "max": 2,
        "description": "Sampling temperature used when a profile does not set one."
    },
    {
        "key": "AGENT_REASONING_EFFORT",
        "group": "endpoint",
        "type": "enum",
        "values": ["inherit", "low", "medium", "high", "xhigh"],
        "default": "inherit",
        "description": "Default reasoning effort inherited by layer models whose effort is set to inherit."
    },
    {
        "key": "RESPONSE_FORMAT_MODE",
        "group": "endpoint",
        "type": "enum",
        "values": [
            "auto",
            "always",
            "never"
        ],
        "default": "auto",
        "description": "Whether to send response_format. auto stops sending it to an endpoint that rejected it, always keeps sending it, never leaves it out from the start."
    },
    {
        "key": "AGENT_SCHEMA",
        "group": "endpoint",
        "type": "enum",
        "values": [
            "default",
            "strict"
        ],
        "default": "default",
        "fixed": true,
        "description": "Which response schema file to send. Read once at startup."
    },
    {
        "key": "AGENT_PROVIDER",
        "group": "endpoint",
        "type": "enum",
        "values": [
            "openai-compatible",
            "openai",
            "openai-responses",
            "anthropic",
            "gemini",
            "azure-openai",
            "bedrock",
            "ollama",
            "openrouter"
        ],
        "default": "openai-compatible",
        "description": "Which LLM API the endpoint speaks. openai-compatible keeps AGENT_BASE_URL as is; for any other provider AGENT_BASE_URL is used only when set, otherwise the vendor endpoint applies."
    },
    {
        "key": "AGENT_PROVIDER_REGION",
        "group": "endpoint",
        "type": "string",
        "default": "us-east-1",
        "description": "AWS region of the bedrock provider (bedrock-runtime.<region>.amazonaws.com)."
    },
    {
        "key": "AZURE_OPENAI_API_VERSION",
        "group": "endpoint",
        "type": "string",
        "default": "2024-10-21",
        "description": "api-version sent to Azure OpenAI deployments. Not used with a /openai/v1 base URL."
    },
    {
        "key": "BEDROCK_ACCESS_KEY_ID",
        "group": "endpoint",
        "type": "string",
        "default": "",
        "secret": true,
        "description": "IAM access key id for the bedrock provider (SigV4). Not needed with a Bedrock API key in AGENT_API_KEY."
    },
    {
        "key": "BEDROCK_SECRET_ACCESS_KEY",
        "group": "endpoint",
        "type": "string",
        "default": "",
        "secret": true,
        "description": "IAM secret access key for the bedrock provider (SigV4)."
    },
    {
        "key": "BEDROCK_SESSION_TOKEN",
        "group": "endpoint",
        "type": "string",
        "default": "",
        "secret": true,
        "description": "Session token for temporary IAM credentials of the bedrock provider."
    },
    {
        "key": "PROMPT_CACHING",
        "group": "endpoint",
        "type": "boolean",
        "default": true,
        "description": "Mark the stable prompt prefix (system prompt, tool list) for caching where the provider needs it marked (Anthropic, Bedrock). OpenAI and Gemini cache automatically."
    },
    {
        "key": "PROVIDER_ROLES",
        "group": "endpoint",
        "type": "string",
        "default": "",
        "secret": true,
        "description": "JSON map of role (MAIN, L1, L2, L3, SUMMARY) to a provider spec {provider, model, baseUrl, apiKey, fallbacks} or \"provider:model\". Empty uses the primary endpoint for every role. A layer's Provider/Model ref in ENDPOINT_<ROLE>_MODEL wins over this map."
    },
    {
        "key": "PROVIDER_FALLBACKS",
        "group": "endpoint",
        "type": "string",
        "default": "",
        "secret": true,
        "description": "JSON list of provider specs tried in order when the primary still fails after MAX_REQUEST_RETRIES. An entry for another provider must name its own model and key."
    },
    {
        "key": "ENDPOINT_MAIN_BASE_URL",
        "group": "endpoint.main",
        "type": "string",
        "default": "",
        "description": "Base URL for the root orchestrator. Empty inherits AGENT_BASE_URL."
    },
    {
        "key": "ENDPOINT_MAIN_API_KEY",
        "group": "endpoint.main",
        "type": "string",
        "default": "",
        "secret": true,
        "description": "API key for the root orchestrator. Empty inherits AGENT_API_KEY."
    },
    {
        "key": "ENDPOINT_MAIN_MODEL",
        "group": "endpoint.main",
        "type": "string",
        "default": "",
        "description": "Model for the root orchestrator. Empty means no model: Main refuses to run until one is set (there is no AGENT_MODEL fallback; the CLI's --model overrides it for one session). Accepts a Provider/Model reference (p-anthropic/claude-opus-4-1) into PROVIDERS."
    },
    {
        "key": "ENDPOINT_MAIN_CONTEXT_TOKENS",
        "group": "endpoint.main",
        "type": "number",
        "default": 0,
        "min": 0,
        "max": 2000000,
        "description": "Configured token context window for the main endpoint model; 0 inherits CONTEXT_WINDOW_TOKENS."
    },
    {
        "key": "ENDPOINT_MAIN_TEMPERATURE",
        "group": "endpoint.main",
        "type": "number",
        "default": -1,
        "min": -1,
        "max": 2,
        "description": "Temperature for the root orchestrator. Minus one inherits the profile's value, then AGENT_TEMPERATURE."
    },
    {
        "key": "ENDPOINT_MAIN_REASONING_EFFORT",
        "group": "endpoint.main",
        "type": "enum",
        "values": ["inherit", "low", "medium", "high", "xhigh"],
        "default": "inherit",
        "description": "Reasoning effort for the root orchestrator. Inherit uses AGENT_REASONING_EFFORT."
    },
    {
        "key": "ENDPOINT_L1_BASE_URL",
        "group": "endpoint.l1",
        "type": "string",
        "default": "",
        "description": "Base URL for sub-agents at depth 1. Empty inherits AGENT_BASE_URL."
    },
    {
        "key": "ENDPOINT_L1_API_KEY",
        "group": "endpoint.l1",
        "type": "string",
        "default": "",
        "secret": true,
        "description": "API key for sub-agents at depth 1. Empty inherits AGENT_API_KEY."
    },
    {
        "key": "ENDPOINT_L1_MODEL",
        "group": "endpoint.l1",
        "type": "string",
        "default": "",
        "description": "Model for sub-agents at depth 1. Empty inherits the Main model (ENDPOINT_MAIN_MODEL, shown as inherited:MAIN). Accepts a Provider/Model reference (p-openai/gpt-4.1) into PROVIDERS."
    },
    {
        "key": "ENDPOINT_L1_CONTEXT_TOKENS",
        "group": "endpoint.l1",
        "type": "number",
        "default": 0,
        "min": 0,
        "max": 2000000,
        "description": "Configured token context window for the l1 endpoint model; 0 inherits CONTEXT_WINDOW_TOKENS."
    },
    {
        "key": "ENDPOINT_L1_TEMPERATURE",
        "group": "endpoint.l1",
        "type": "number",
        "default": -1,
        "min": -1,
        "max": 2,
        "description": "Temperature for sub-agents at depth 1. Minus one inherits the profile's value, then AGENT_TEMPERATURE."
    },
    {
        "key": "ENDPOINT_L1_REASONING_EFFORT",
        "group": "endpoint.l1",
        "type": "enum",
        "values": ["inherit", "low", "medium", "high", "xhigh"],
        "default": "inherit",
        "description": "Reasoning effort for depth-1 agents. Inherit uses AGENT_REASONING_EFFORT."
    },
    {
        "key": "ENDPOINT_L2_BASE_URL",
        "group": "endpoint.l2",
        "type": "string",
        "default": "",
        "description": "Base URL for sub-agents at depth 2. Empty inherits AGENT_BASE_URL."
    },
    {
        "key": "ENDPOINT_L2_API_KEY",
        "group": "endpoint.l2",
        "type": "string",
        "default": "",
        "secret": true,
        "description": "API key for sub-agents at depth 2. Empty inherits AGENT_API_KEY."
    },
    {
        "key": "ENDPOINT_L2_MODEL",
        "group": "endpoint.l2",
        "type": "string",
        "default": "",
        "description": "Model for sub-agents at depth 2. Empty inherits the Main model (ENDPOINT_MAIN_MODEL, shown as inherited:MAIN). Accepts a Provider/Model reference (p-openrouter/qwen/qwen-2.5) into PROVIDERS."
    },
    {
        "key": "ENDPOINT_L2_CONTEXT_TOKENS",
        "group": "endpoint.l2",
        "type": "number",
        "default": 0,
        "min": 0,
        "max": 2000000,
        "description": "Configured token context window for the l2 endpoint model; 0 inherits CONTEXT_WINDOW_TOKENS."
    },
    {
        "key": "ENDPOINT_L2_TEMPERATURE",
        "group": "endpoint.l2",
        "type": "number",
        "default": -1,
        "min": -1,
        "max": 2,
        "description": "Temperature for sub-agents at depth 2. Minus one inherits the profile's value, then AGENT_TEMPERATURE."
    },
    {
        "key": "ENDPOINT_L2_REASONING_EFFORT",
        "group": "endpoint.l2",
        "type": "enum",
        "values": ["inherit", "low", "medium", "high", "xhigh"],
        "default": "inherit",
        "description": "Reasoning effort for depth-2 agents. Inherit uses AGENT_REASONING_EFFORT."
    },
    {
        "key": "ENDPOINT_L3_BASE_URL",
        "group": "endpoint.l3",
        "type": "string",
        "default": "",
        "description": "Base URL for sub-agents at depth 3 and deeper. Empty inherits AGENT_BASE_URL."
    },
    {
        "key": "ENDPOINT_L3_API_KEY",
        "group": "endpoint.l3",
        "type": "string",
        "default": "",
        "secret": true,
        "description": "API key for sub-agents at depth 3 and deeper. Empty inherits AGENT_API_KEY."
    },
    {
        "key": "ENDPOINT_L3_MODEL",
        "group": "endpoint.l3",
        "type": "string",
        "default": "",
        "description": "Model for sub-agents at depth 3 and deeper. Empty inherits the Main model (ENDPOINT_MAIN_MODEL, shown as inherited:MAIN). Accepts a Provider/Model reference into PROVIDERS."
    },
    {
        "key": "ENDPOINT_L3_CONTEXT_TOKENS",
        "group": "endpoint.l3",
        "type": "number",
        "default": 0,
        "min": 0,
        "max": 2000000,
        "description": "Configured token context window for the l3 endpoint model; 0 inherits CONTEXT_WINDOW_TOKENS."
    },
    {
        "key": "ENDPOINT_L3_TEMPERATURE",
        "group": "endpoint.l3",
        "type": "number",
        "default": -1,
        "min": -1,
        "max": 2,
        "description": "Temperature for sub-agents at depth 3 and deeper. Minus one inherits the profile's value, then AGENT_TEMPERATURE."
    },
    {
        "key": "ENDPOINT_L3_REASONING_EFFORT",
        "group": "endpoint.l3",
        "type": "enum",
        "values": ["inherit", "low", "medium", "high", "xhigh"],
        "default": "inherit",
        "description": "Reasoning effort for depth-3+ agents. Inherit uses AGENT_REASONING_EFFORT."
    },
    {
        "key": "ENDPOINT_SUMMARY_BASE_URL",
        "group": "endpoint.summary",
        "type": "string",
        "default": "",
        "description": "Base URL for the context summariser. Empty inherits AGENT_BASE_URL."
    },
    {
        "key": "ENDPOINT_SUMMARY_API_KEY",
        "group": "endpoint.summary",
        "type": "string",
        "default": "",
        "secret": true,
        "description": "API key for the context summariser. Empty inherits AGENT_API_KEY."
    },
    {
        "key": "ENDPOINT_SUMMARY_MODEL",
        "group": "endpoint.summary",
        "type": "string",
        "default": "",
        "description": "Model for the context summariser. Empty inherits the Main model (ENDPOINT_MAIN_MODEL, shown as inherited:MAIN). Accepts a Provider/Model reference into PROVIDERS."
    },
    {
        "key": "ENDPOINT_SUMMARY_CONTEXT_TOKENS",
        "group": "endpoint.summary",
        "type": "number",
        "default": 0,
        "min": 0,
        "max": 2000000,
        "description": "Configured token context window for the summary endpoint model; 0 inherits CONTEXT_WINDOW_TOKENS."
    },
    {
        "key": "ENDPOINT_SUMMARY_TEMPERATURE",
        "group": "endpoint.summary",
        "type": "number",
        "default": -1,
        "min": -1,
        "max": 2,
        "description": "Temperature for the context summariser. Minus one inherits the profile's value, then AGENT_TEMPERATURE."
    },
    {
        "key": "ENDPOINT_SUMMARY_REASONING_EFFORT",
        "group": "endpoint.summary",
        "type": "enum",
        "values": ["inherit", "low", "medium", "high", "xhigh"],
        "default": "inherit",
        "description": "Reasoning effort for the context summariser. Inherit uses AGENT_REASONING_EFFORT."
    },
    {
        "key": "UPLOAD_MAX_REQUEST_BYTES",
        "group": "tools",
        "type": "number",
        "default": 41943040,
        "min": 1048576,
        "max": 536870912,
        "description": "Maximum size of one multipart upload request in bytes."
    },
    {
        "key": "UPLOAD_MAX_FILE_BYTES",
        "group": "tools",
        "type": "number",
        "default": 20971520,
        "min": 1024,
        "max": 268435456,
        "description": "Maximum size of one uploaded file in bytes."
    },
    {
        "key": "UPLOAD_MAX_FILES",
        "group": "tools",
        "type": "number",
        "default": 8,
        "min": 1,
        "max": 32,
        "description": "Maximum number of files accepted in one upload request."
    },
    {
        "key": "MAX_ITERATIONS",
        "group": "budget",
        "type": "number",
        "default": 50,
        "min": 1,
        "max": 1000,
        "description": "Iterations one agent may spend."
    },
    {
        "key": "MAX_RUN_MS",
        "group": "budget",
        "type": "number",
        "default": 1800000,
        "min": 1000,
        "description": "Wall clock budget for a whole run (default 30 minutes for multi-step projects with slow models)."
    },
    {
        "key": "MAX_REQUEST_MS",
        "group": "budget",
        "type": "number",
        "default": 0,
        "min": 0,
        "description": "Total time limit for one model request. 0 (the default): no total limit, the first-token and idle timeouts decide (MODEL_FIRST_TOKEN_TIMEOUT_MS, MODEL_IDLE_TIMEOUT_MS)."
    },
    {
        "key": "MAX_REQUEST_RETRIES",
        "group": "budget",
        "type": "number",
        "default": 3,
        "min": 0,
        "max": 10,
        "description": "Retries after a transient endpoint failure."
    },
    {
        "key": "RETRY_BASE_MS",
        "group": "budget",
        "type": "number",
        "default": 500,
        "min": 10,
        "description": "Base delay for the retry backoff."
    }
];
