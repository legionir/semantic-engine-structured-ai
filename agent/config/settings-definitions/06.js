"use strict";

/* Agent quality settings (roadmap group 5: P3-03 .. P3-09). */

module.exports = [
    {
        "key": "GIT_ALLOW_FORCE_PUSH",
        "group": "tools",
        "type": "boolean",
        "default": false,
        "description": "Whether git_push may be asked for force: true (sent as --force-with-lease). Off: every force push is refused, approved or not."
    },
    {
        "key": "GIT_WORKTREE_ROOTS",
        "group": "tools",
        "type": "string",
        "default": "",
        "description": "Comma-separated absolute folders git_worktree may create worktrees in, besides the workspace itself. A path outside both is refused."
    },
    {
        "key": "RUN_SNAPSHOTS",
        "group": "persistence",
        "type": "boolean",
        "default": true,
        "description": "Before and after every run in a git workspace, record the whole working tree under refs/structured-ai/runs/<run> without touching the branch or the index, so a task can be diffed and reverted as a unit."
    },
    {
        "key": "MAX_RUN_COST_USD",
        "group": "budget",
        "type": "number",
        "default": 0,
        "min": 0,
        "description": "Dollar cap for one run, from the token usage the endpoint reports and the model's price. 0: no cap; the cost is still counted and shown."
    },
    {
        "key": "RUN_MAX_TOKENS",
        "group": "budget",
        "type": "number",
        "default": 0,
        "min": 0,
        "description": "Token budget for one run: input plus output tokens of every model request. From the usage the endpoint reports, estimated from the text when it reports none, so it also works for local and unpriced models. When it is reached the run stops (BUDGET_EXCEEDED). 0: no budget."
    },
    {
        "key": "MODEL_PRICES",
        "group": "budget",
        "type": "string",
        "default": "",
        "description": "JSON object of extra or corrected prices in dollars per million tokens, by model name or prefix: {\"my-model\": {\"input\": 0.5, \"output\": 1.5}}. Merged over the built-in table."
    },
    {
        "key": "GOAL_MAX_CHECKS",
        "group": "budget",
        "type": "number",
        "default": 3,
        "min": 0,
        "max": 20,
        "description": "How many times a run with a goal is sent back to work when its final answer does not meet the goal. 0 checks the goal but never sends it back."
    },
    {
        "key": "PROJECT_RULES_ENABLED",
        "group": "context",
        "type": "boolean",
        "default": true,
        "description": "Read rule files from .agent/rules, .claude/rules and .cursor/rules. A rule with globs front matter reaches the model only once the agent works on a matching file; one without globs always applies."
    },
    {
        "key": "PROJECT_RULES_MAX_CHARS",
        "group": "context",
        "type": "number",
        "default": 12000,
        "min": 500,
        "max": 200000,
        "description": "Most characters of project rules placed in one request."
    },
    {
        "key": "REVIEW_MAX_DIFF_CHARS",
        "group": "context",
        "type": "number",
        "default": 60000,
        "min": 2000,
        "max": 1000000,
        "description": "Longest diff the reviewer reads in one review; a longer one is cut and the cut is reported."
    },
    {
        "key": "DASHBOARD_PRIVATE_SOURCES",
        "group": "console",
        "type": "boolean",
        "default": false,
        "description": "Whether a home-page widget may read its data from a loopback, private or link-local address (a service on this machine or its network). Off: only public addresses."
    },
    {
        "key": "CHAT_MAX_ATTACHMENT_BYTES",
        "group": "console",
        "type": "number",
        "default": 5000000,
        "min": 10000,
        "max": 20000000,
        "description": "Largest file, in bytes, that can be sent with one message in the home page's direct chat. Images go to the model as images, text files as text."
    },
    {
        "key": "PREVIEW_DOMAIN",
        "group": "console",
        "type": "string",
        "default": "",
        "description": "Base domain for subdomain previews: an app on port 3000 opens at 3000.<domain>, e.g. preview.example.com or https://preview.example.com:8443. Needs wildcard DNS to this server and, for HTTPS, a wildcard certificate at your reverse proxy. localhost:<console port> works on this machine with no setup. Empty: subdomain previews are off (path previews and tunnels still work)."
    },
    {
        "key": "PREVIEW_PORTS",
        "group": "console",
        "type": "string",
        "default": "1024-65535",
        "description": "Local ports a preview may open: ports and ranges separated by commas, e.g. 3000,5173,8000-8999. The console's own port is never opened."
    },
    {
        "key": "PREVIEW_PUBLIC_LINKS",
        "group": "console",
        "type": "boolean",
        "default": false,
        "description": "Whether subdomain and tunnel previews open for anyone who has the address. Off: they open only from a one-time link the console gives the admin, which signs that browser in for 12 hours."
    },
    {
        "key": "PREVIEW_TUNNEL_PROVIDER",
        "group": "console",
        "type": "enum",
        "values": ["cloudflared", "ngrok"],
        "default": "cloudflared",
        "description": "Tunnel used for a public preview address when none is chosen. cloudflared's quick tunnels need no account; ngrok needs an authtoken. The program must be installed on this server."
    },
    {
        "key": "PREVIEW_NGROK_AUTHTOKEN",
        "group": "console",
        "type": "string",
        "default": "",
        "secret": true,
        "description": "ngrok authtoken for preview tunnels. Empty: ngrok uses its own configuration file."
    }
];
