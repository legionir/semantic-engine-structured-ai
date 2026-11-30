/*
|--------------------------------------------------------------------------
| MCP → Connect: an external agent on this server and its workspace
|--------------------------------------------------------------------------
|
| Claude Code, Codex, Cursor or any MCP client reaches this console at
| /mcp with a token in the Authorization header. The panel shows the
| address, a ready command or config for each client (the token stays in
| the STRUCTURED_AI_TOKEN environment variable, never in the snippet) and
| what the agent will be able to do at the current access level.
|--------------------------------------------------------------------------
*/

import { html } from "./dom.js";
import { touch } from "./store.js";


const SERVER_NAME = "structured-ai";

const GROUP_TITLES = {
    read: "Read",
    write: "Change files",
    exec: "Run on the server"
};

const GROUP_NOTES = {
    read: "files, search, git status / diff / log, the plan",
    write: "write, edit, patch, move, delete, git add / commit, plan changes",
    exec: "commands and background processes; admin token only"
};


export function mcpEndpoint(origin, path = "/mcp") {

    return `${String(origin || "").replace(/\/+$/, "")}${path}`;
}


/* one ready-to-paste setup per client; the token comes from the environment */
export function connectSnippets(endpoint) {

    const origin = endpoint.replace(/\/mcp$/, "");

    return [
        {
            id: "claude",
            label: "Claude Code",
            where: "Run in a terminal",
            text: `claude mcp add --transport http ${SERVER_NAME} ${endpoint} \\\n  --header "Authorization: Bearer $STRUCTURED_AI_TOKEN"`
        },
        {
            id: "codex",
            label: "Codex",
            where: "Add to ~/.codex/config.toml",
            text: `[mcp_servers.${SERVER_NAME}]\nurl = "${endpoint}"\nbearer_token_env_var = "STRUCTURED_AI_TOKEN"`
        },
        {
            id: "cursor",
            label: "Cursor",
            where: "Add to ~/.cursor/mcp.json (or .cursor/mcp.json in a project)",
            text: JSON.stringify({
                mcpServers: {
                    [SERVER_NAME]: {
                        url: endpoint,
                        headers: { Authorization: "Bearer ${env:STRUCTURED_AI_TOKEN}" }
                    }
                }
            }, null, 2)
        },
        {
            id: "stdio",
            label: "Other (stdio)",
            where: "For clients that only start a command; needs this project's agent CLI on that machine",
            text: JSON.stringify({
                mcpServers: {
                    [SERVER_NAME]: {
                        command: "agent",
                        args: ["mcp-serve", origin],
                        env: { AGENT_CONSOLE_TOKEN: "<your token>" }
                    }
                }
            }, null, 2)
        }
    ];
}


async function copy(mcp, id, text) {

    try {
        await navigator.clipboard.writeText(text);
        mcp.connectCopied = id;
    } catch {
        mcp.connectCopied = `${id}:failed`;
    }

    touch("mcp");

    setTimeout(() => {
        if (mcp.connectCopied && mcp.connectCopied.startsWith(id)) {
            mcp.connectCopied = null;
            touch("mcp");
        }
    }, 1600);
}


function CopyButton({ mcp, id, text, label = "Copy" }) {

    const state = mcp.connectCopied === id ? "Copied" : mcp.connectCopied === `${id}:failed` ? "Copy failed" : label;

    return html`<button type="button" class="ghost mcp-connect-copy" data-copy=${id} onClick=${() => copy(mcp, id, text)}>${state}</button>`;
}


export function ConnectPanel({ mcp, origin = typeof location !== "undefined" ? location.origin : "" }) {

    const serve = mcp.payload?.serve || null;

    if (!serve) {
        return html`<p class="muted">Loading…</p>`;
    }

    const endpoint = mcpEndpoint(origin, serve.path || "/mcp");
    const snippets = connectSnippets(endpoint);
    const chosen = snippets.find(item => item.id === mcp.connectClient) || snippets[0];
    const groups = Object.entries(serve.groups || {}).filter(([, names]) => names.length);
    const choose = id => {
        mcp.connectClient = id;
        touch("mcp");
    };

    return html`<div class="mcp-connect">
        ${serve.enabled ? null : html`<p class="mcp-connect-off" role="alert">MCP serving is off. Turn on <b>MCP serve enabled</b> in Settings to accept external agents.</p>`}

        <section class="mcp-connect-step">
            <h4>Address</h4>
            <div class="mcp-connect-line">
                <code class="mcp-connect-endpoint">${endpoint}</code>
                <${CopyButton} mcp=${mcp} id="endpoint" text=${endpoint} />
            </div>
        </section>

        <section class="mcp-connect-step">
            <h4>Token</h4>
            <p class="mcp-connect-note">Keep it in an environment variable on the agent's machine. The console token reaches every project and can run commands; a project token (Agent console tokens) only its projects, with its own read / write rights.</p>
            <div class="mcp-connect-line">
                <code>${"export STRUCTURED_AI_TOKEN=<your token>"}</code>
            </div>
        </section>

        <section class="mcp-connect-step">
            <h4>Client</h4>
            <div class="mcp-connect-clients" role="tablist">
                ${snippets.map(item => html`<button type="button" role="tab" aria-selected=${item.id === chosen.id}
                    class=${`chip${item.id === chosen.id ? " active" : ""}`} onClick=${() => choose(item.id)}>${item.label}</button>`)}
            </div>
            <div class="mcp-connect-snippet">
                <div class="mcp-connect-snippet-head">
                    <span class="mcp-connect-note">${chosen.where}</span>
                    <${CopyButton} mcp=${mcp} id=${`snippet-${chosen.id}`} text=${chosen.text} />
                </div>
                <pre>${chosen.text}</pre>
            </div>
        </section>

        <section class="mcp-connect-step">
            <h4>What the agent can do</h4>
            <ul class="mcp-connect-groups">
                <li><b>Hand off a task</b> <span>list_projects, run_task, task_status: structured-ai's own agent does the work</span></li>
                ${groups.map(([group, names]) => html`<li data-group=${group}>
                    <b>${GROUP_TITLES[group] || group}</b> <span>${GROUP_NOTES[group] || ""}</span>
                    <div class="mcp-connect-tools">${names.map(name => html`<code>${name}</code>`)}</div>
                </li>`)}
            </ul>
            <p class="mcp-connect-note">Access level: <b>${serve.workspace}</b> (Settings → MCP serve workspace tools). Every call is checked against the policy and appears in Logs under <code>mcp</code>; the client asks you before each tool runs.</p>
        </section>
    </div>`;
}
