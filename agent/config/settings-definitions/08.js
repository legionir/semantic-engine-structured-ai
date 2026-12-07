"use strict";

/* Hardening and efficiency settings (docs/audit-remediation-plan.md). */

module.exports = [
    {
        "key": "AGENT_PROFILE",
        "group": "endpoint",
        "type": "enum",
        "values": ["full", "lite"],
        "default": "full",
        "description": "lite is for small and local models: the main agent gets 12 core tools, one short prompt, no skill/agent lists, no delegation and no response schema, so the first request is about 15 KB instead of about 80 KB."
    },
    {
        "key": "ENDPOINT_L1_PROFILE",
        "group": "endpoint.l1",
        "type": "enum",
        "values": ["full", "lite"],
        "default": "lite",
        "description": "Profile for depth-1 sub-agents. lite limits them to the twelve core coding tools, removes the skill list and disables nested delegation."
    },
    {
        "key": "GIT_RUN_REPO_HOOKS",
        "group": "tools",
        "type": "boolean",
        "default": false,
        "description": "Let the repository's own git hooks (pre-commit, post-checkout, ...) run when the agent commits or checks out. Off by default: hooks live in files the agent can change and run outside the sandbox."
    },
    {
        "key": "GIT_TRUSTED_FILTERS",
        "group": "tools",
        "type": "string",
        "default": "",
        "description": "Comma-separated filter/diff driver names from the repository's own git config that the agent's git may run (git-lfs and git-crypt with standard commands always run). Any other locally configured filter, merge driver or program is switched off for the agent's git commands."
    },
    {
        "key": "PREVIEW_PATH_TRUSTED",
        "group": "console",
        "type": "boolean",
        "default": false,
        "description": "Allow path previews (/preview/<port>/). The app is served from the console's own origin, so its scripts act with your admin session: turn this on only for apps you trust. Subdomain and tunnel previews are separate origins and need no trust."
    },
    {
        "key": "CONSOLE_FRAME_ANCESTORS",
        "group": "console",
        "type": "string",
        "default": "'none'",
        "description": "Which sites may show the console inside a frame (the CSP frame-ancestors value). 'none' stops clickjacking; list origins (for example https://portal.example.com) only if you embed the console."
    },
    {
        "key": "SECRET_STORE_KEY_FILE",
        "group": "mcp",
        "type": "string",
        "default": "",
        "fixed": true,
        "description": "Where the secret store's key file is kept. Empty: <data home>/secrets.key. Put it outside the data home (for example on another volume) so a copy of the data home alone cannot open the store. Not used when SECRET_STORE_KEY is set."
    },
    {
        "key": "MODEL_STREAM",
        "group": "endpoint",
        "type": "boolean",
        "default": true,
        "description": "Ask the model to stream its answer. The console shows the text as it is written, and a slow model is judged by its silences, not by one total timeout. A server that ignores it still works."
    },
    {
        "key": "MODEL_CATALOG_TTL_MS",
        "group": "endpoint",
        "type": "number",
        "default": 300000,
        "min": 0,
        "max": 86400000,
        "description": "How long a provider's model list is reused before it is fetched again (the LLM settings picker and the chat picker). 0 fetches every time. A failed fetch is never kept as an empty list; Refresh in the picker always fetches now."
    },
    {
        "key": "TOOL_DECLARATIONS",
        "group": "endpoint",
        "type": "string",
        "enum": [
            "full",
            "lean"
        ],
        "default": "lean",
        "description": "lean is the default: dashboard, discussion, MCP administration and scheduling tools are omitted unless the current task asks for that category; tools already used in the conversation stay declared. full sends every declared tool."
    },
    {
        "key": "TOOL_PROTOCOL",
        "group": "endpoint",
        "type": "string",
        "enum": [
            "auto",
            "native",
            "envelope",
            "both"
        ],
        "default": "auto",
        "description": "auto preserves the compatible dual-channel request and accepts native tool calls or the JSON action envelope. native uses function calls only, omits response_format, and exposes final_answer as the terminal function. envelope sends only the JSON action envelope. both is a legacy dual-channel compatibility mode; prefer auto."
    },
    {
        "key": "MODEL_REPETITION_GUARD",
        "group": "endpoint",
        "type": "boolean",
        "default": true,
        "description": "Stop a streamed answer that is stuck writing the same text over and over (a generation loop) and retry it, instead of waiting minutes for the token limit."
    },
    {
        "key": "MODEL_FIRST_TOKEN_TIMEOUT_MS",
        "group": "endpoint",
        "type": "number",
        "default": 300000,
        "min": 1000,
        "description": "How long to wait for the first part of an answer, in milliseconds. Generous by default because a model on a CPU can read a long prompt for minutes. Without streaming it bounds the whole answer."
    },
    {
        "key": "MODEL_IDLE_TIMEOUT_MS",
        "group": "endpoint",
        "type": "number",
        "default": 120000,
        "min": 1000,
        "description": "The longest silence allowed once a streamed answer has started, in milliseconds. Slow endpoints may pause longer than a minute between parts; raise this before assuming the model is gone."
    },
    {
        "key": "EVENTSTORE_RETENTION_DAYS",
        "group": "persistence",
        "type": "number",
        "default": 30,
        "min": 0,
        "max": 3650,
        "description": "Days of event store files kept per project; older days are removed when the console starts and once a day. 0 keeps them all."
    },
    {
        "key": "USAGE_RETENTION_DAYS",
        "group": "persistence",
        "type": "number",
        "default": 90,
        "min": 0,
        "max": 3650,
        "description": "Days of the token usage log (one line per model request, shown under More → Usage) kept per project; older days are removed when the console starts and once a day. 0 keeps them all."
    },
    {
        "key": "JOURNAL_RETENTION_DAYS",
        "group": "journal",
        "type": "number",
        "default": 30,
        "min": 0,
        "max": 3650,
        "description": "Days of journal folders kept per project; older days are removed when the console starts and once a day. 0 keeps them all."
    },
    {
        "key": "RUN_SNAPSHOT_MAX",
        "group": "persistence",
        "type": "number",
        "default": 50,
        "min": 0,
        "max": 10000,
        "description": "Runs whose before/after snapshots are kept in a project's git repository; older ones are dropped. 0 keeps them all."
    },
    {
        "key": "DIRECT_CHAT_MAX",
        "group": "persistence",
        "type": "number",
        "default": 200,
        "min": 0,
        "max": 100000,
        "description": "Direct chats kept on the dashboard; creating one past the limit deletes the least recently used. 0 keeps them all."
    },
    {
        "key": "CONSOLE_BASE_PATH",
        "group": "console",
        "type": "string",
        "default": "",
        "description": "The sub-path the console is published under behind a reverse proxy that passes the path on unchanged (nginx `location /ai { proxy_pass http://127.0.0.1:7791; }` needs /ai). Requests under it are served with it removed and the pages link back through it; requests without it still work. Empty: the console sits at the root."
    },
    {
        "key": "UPDATE_CHANNEL",
        "group": "console",
        "type": "enum",
        "values": [
            "release",
            "branch"
        ],
        "default": "branch",
        "description": "Which new versions the console offers to install: branch follows every change merged into UPDATE_BRANCH; release follows only the GitHub releases (tags vX.Y.Z, the highest stable one)."
    },
    {
        "key": "UPDATE_BRANCH",
        "group": "console",
        "type": "string",
        "default": "main",
        "description": "The remote branch followed when UPDATE_CHANNEL=branch."
    },
    {
        "key": "UPDATE_REMOTE",
        "group": "console",
        "type": "string",
        "default": "origin",
        "description": "The git remote new versions are fetched from (the server's own git credentials are used, so a private repository works when git fetch does)."
    },
    {
        "key": "UPDATE_CHECK_HOURS",
        "group": "console",
        "type": "number",
        "default": 12,
        "min": 0,
        "max": 720,
        "description": "How often the console looks for a new version, in hours (and a minute after it starts). It only looks: installing is always a click in System. 0 never looks by itself."
    },
    {
        "key": "UPDATE_RESTART",
        "group": "console",
        "type": "enum",
        "values": [
            "auto",
            "exit",
            "spawn"
        ],
        "default": "auto",
        "description": "How the console starts again after an update or a restart. exit: it exits and its service manager starts it (systemd with Restart=always or on-failure, pm2); spawn: it starts a watcher that starts the new process and rolls back if it does not come up; auto: exit under systemd or pm2, spawn otherwise."
    },
    {
        "key": "UPDATE_DRAIN_TIMEOUT_S",
        "group": "console",
        "type": "number",
        "default": 900,
        "min": 30,
        "max": 86400,
        "description": "How long an update waits for the running tasks to finish before it gives up (seconds). New tasks are refused meanwhile; queued messages still run. Choosing \"stop the running tasks\" does not wait."
    }
];
