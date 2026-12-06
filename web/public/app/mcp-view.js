/*
|--------------------------------------------------------------------------
| MCP view
|--------------------------------------------------------------------------
|
| The servers this runtime can reach and the tools they offer, plus the
| raw workspace config. The body is drawn from the store, so a refresh
| (a toggle, a reconnect, a save) updates the list in place: a half-filled
| "Connect a server" form and an edited JSON buffer survive it, which the
| old rebuild-on-refresh did not allow.
|
| Form fields and the JSON editor are uncontrolled; a successful connect
| clears the form by remounting it (formKey), and a freshly loaded config
| replaces the buffer by remounting the editor (configKey).
|--------------------------------------------------------------------------
*/

import { html } from "./dom.js";
import { Catalog, Secrets } from "./mcp-catalog-view.js";
import { createMcpExtrasState } from "./mcp-extras.js";
import { ImportPanel, RegistryPanel, ServerControls } from "./mcp-extras-view.js";
import { SkeletonCards, SkeletonLines } from "./skeleton-view.js";
import { ConnectPanel } from "./mcp-connect-view.js";


const DEFAULT_CONFIG = '{\n  "mcpServers": {}\n}\n';

const ENV_PLACEHOLDER =
    '{"GITHUB_TOKEN":"${env:GITHUB_TOKEN}"} or\\nGITHUB_TOKEN=ghp_xxx\\nNODE_ENV=production';

const HEADERS_PLACEHOLDER =
    '{"X-API-Key":"xxx","Authorization":"Bearer xxx"} or\\nX-API-Key: xxx\\nAuthorization: Bearer xxx';



export function createMcpState() {

    return {
        payload: null,
        loading: false,
        error: null,
        tab: "servers",
        /* Connect: the client whose setup is shown, and the last copy */
        connectClient: "claude",
        connectCopied: null,
        transport: "stdio",
        formKey: 0,
        formMessage: "",
        connecting: false,
        customHeaders: [{ id: 1, name: "", value: "" }],
        rowErrors: new Map(),
        pending: new Set(),
        configText: DEFAULT_CONFIG,
        configPath: "",
        configKey: 0,
        configLoading: false,
        configError: null,
        configNotice: "",
        configTarget: "workspace",
        saving: false,
        /* P4-02 catalogue: loaded when its tab is first opened */
        catalog: null,
        catalogError: null,
        catalogFilter: "",
        activeEntry: null,
        activationKey: 0,
        activation: { busy: false, error: null, result: null, missing: null },
        deactivating: new Set(),
        entryErrors: new Map(),
        forgetSecrets: true,
        /* P4-03 one-click installs, by prerequisite id */
        installs: new Map(),
        /* P4-01 secret names (never values) */
        secrets: null,
        secretsError: null,
        secretKey: 0,
        secretMessage: "",
        secretBusy: false,
        /* group 6: tool switches, import, registry, resources and prompts */
        extras: createMcpExtrasState(),
        /* P4-10: the latest progress of each server's running call */
        progress: new Map()
    };
}


export function mcpStateLabel(server) {

    if (!server.enabled) {
        return "off";
    }

    if (server.state === "reconnecting") {
        return reconnectLabel(server);
    }

    return {
        ready: "connected",
        idle: "not contacted yet",
        connecting: "connecting",
        failed: "unreachable",
        closed: "closed"
    }[server.state] || server.state;
}


/* P4-04: "reconnecting in 4s (attempt 2)" */
export function reconnectLabel(server, now = Date.now()) {

    const reconnect = server.reconnect || {};
    const wait = reconnect.next_at ? Math.max(0, Math.ceil((reconnect.next_at - now) / 1000)) : null;

    return `reconnecting${wait === null ? "" : ` in ${wait}s`}${reconnect.attempt ? ` (attempt ${reconnect.attempt})` : ""}`;
}


function ago(at, now = Date.now()) {

    if (!at) return "";

    const seconds = Math.max(0, Math.round((now - at) / 1000));

    if (seconds < 60) return `${seconds}s ago`;
    if (seconds < 3600) return `${Math.round(seconds / 60)}m ago`;

    return `${Math.round(seconds / 3600)}h ago`;
}


export function mcpSubtitle(payload) {

    const servers = Array.isArray(payload?.servers) ? payload.servers : [];

    return `${payload?.tool_count || 0} tool(s) from ${
        servers.filter(server => server.state === "ready").length} connected server(s)`;
}


/* env accepts a JSON object or KEY=VALUE lines (# comments allowed) */
export function parseEnvInput(raw) {

    const trimmed = String(raw ?? "").trim();

    if (!trimmed) return undefined;

    try {
        const parsed = JSON.parse(trimmed);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
    } catch {
        /* not JSON: KEY=VALUE lines */
    }

    const env = {};

    for (const line of trimmed.split(/\n/)) {
        const entry = line.trim();
        if (!entry || entry.startsWith("#")) continue;
        const eq = entry.indexOf("=");
        if (eq === -1) continue;
        const key = entry.slice(0, eq).trim();
        if (key) env[key] = entry.slice(eq + 1).trim();
    }

    return Object.keys(env).length ? env : undefined;
}


/* headers accepts a JSON object or Header: Value / Header=Value lines (# comments allowed) */
export function parseHeadersInput(raw) {

    const trimmed = String(raw ?? "").trim();

    if (!trimmed) return undefined;

    try {
        const parsed = JSON.parse(trimmed);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            const result = {};
            for (const [k, v] of Object.entries(parsed)) {
                const key = String(k ?? "").trim();
                if (key) result[key] = String(v ?? "").trim();
            }
            return Object.keys(result).length ? result : undefined;
        }
    } catch {
        /* not JSON: Header: Value lines */
    }

    const headers = {};

    for (const line of trimmed.split(/\n/)) {
        const entry = line.trim();
        if (!entry || entry.startsWith("#")) continue;
        let sep = entry.indexOf(":");
        if (sep === -1) sep = entry.indexOf("=");
        if (sep === -1) continue;
        const key = entry.slice(0, sep).trim();
        const val = entry.slice(sep + 1).trim();
        if (key) headers[key] = val;
    }

    return Object.keys(headers).length ? headers : undefined;
}


/* the POST /api/mcp body from the add form's fields */
export function connectBody(form) {

    const value = name => String(form.elements.namedItem(name)?.value ?? "").trim();
    const args = value("command_args") ? value("command_args").split(/\s+/) : undefined;
    const mergedHeaders = { ...(parseHeadersInput(form.elements.namedItem("headers")?.value) || {}) };

    if (typeof form.querySelectorAll === "function") {
        for (const row of form.querySelectorAll(".mcp-header-row")) {
            const key = String(row.querySelector("input[data-header-key]")?.value ?? "").trim();
            const val = String(row.querySelector("input[data-header-val]")?.value ?? "").trim();
            if (key) mergedHeaders[key] = val;
        }
    }

    return {
        name: value("name"),
        transport: value("transport") || "stdio",
        command: value("command") || undefined,
        args,
        command_args: args,
        url: value("url") || undefined,
        token: value("token") || undefined,
        headers: Object.keys(mergedHeaders).length ? mergedHeaders : undefined,
        env: parseEnvInput(form.elements.namedItem("env")?.value)
    };
}


function serverFacts(server) {

    const facts = [];

    if (server.server?.name) facts.push(`${server.server.name} ${server.server.version || ""}`.trim());
    if (server.connection?.url) facts.push(server.connection.url);
    if (server.connection?.command) {
        facts.push([server.connection.command, ...(server.connection.args || [])].join(" "));
    }

    facts.push(`${server.tool_count} tool${server.tool_count === 1 ? "" : "s"}`);

    if (server.stats?.calls) facts.push(`${server.stats.calls} call${server.stats.calls === 1 ? "" : "s"}`);
    if (server.reconnect?.count) facts.push(`reconnected ${server.reconnect.count}×`);
    if (server.catalog) facts.push(`catalogue: ${server.catalog}`);
    if (server.connection?.headers && typeof server.connection.headers === "object") {
        const headerNames = Object.keys(server.connection.headers);
        if (headerNames.length > 0) facts.push(`headers: ${headerNames.join(", ")}`);
    }
    if (server.scope === "project") facts.push(`projects: ${(server.projects || []).join(", ") || "none"}`);

    return facts.join(" · ");
}


function ServerRow({ server, mcp, actions }) {

    const stateClass = server.enabled ? server.state : "off";
    const busy = mcp.pending.has(server.name);
    const failure = mcp.rowErrors.get(server.name);

    const lastError = !server.error && server.reconnect?.last_error
        ? `last error ${ago(server.reconnect.last_error_at)}: ${server.reconnect.last_error}`
        : null;

    return html`<div class=${`mcp-server ${stateClass}`}>
        <div class="mcp-head">
            <span class=${`mcp-dot ${stateClass}`} title=${mcpStateLabel(server)}></span>
            <span class="name">${server.name}</span>
            <span class="chip">${server.transport}</span>
            <span class=${`state ${stateClass}`}>${mcpStateLabel(server)}</span>
            ${server.builtin ? html`<span class="chip">built-in</span>` : null}
        </div>
        <div class="facts">${serverFacts(server)}</div>
        ${server.error ? html`<div class="mcp-error">${server.error}</div>` : null}
        ${lastError ? html`<div class="mcp-last-error muted">${lastError}</div>` : null}
        ${failure ? html`<div class="mcp-error">${failure}</div>` : null}
        <div class="mcp-actions">
            ${server.enabled ? html`<button type="button" class="ghost" disabled=${busy} onClick=${() => actions.reconnect(server)}>Reconnect</button>` : null}
            <button type="button" class="ghost" disabled=${busy} onClick=${() => actions.toggle(server)}>
                ${server.enabled ? "Disable" : "Enable"}
            </button>
            <button type="button" class="ghost danger" disabled=${busy} onClick=${() => actions.remove(server)}>Remove</button>
        </div>
        ${server.enabled ? html`<${ServerControls} server=${server} mcp=${mcp} actions=${actions} />` : null}
    </div>`;
}


function Field({ name, label, placeholder, hidden }) {

    return html`<label class="mcp-field" hidden=${hidden}>
        <span class="label">${label}</span>
        <input type="text" name=${name} placeholder=${placeholder} />
    </label>`;
}


function AddForm({ mcp, actions }) {

    const local = mcp.transport === "stdio";
    const rows = Array.isArray(mcp.customHeaders) ? mcp.customHeaders : [];

    return html`<form class="mcp-add" key=${mcp.formKey} onSubmit=${event => { event.preventDefault(); actions.connect(event.currentTarget); }}>
        <h3>Connect a server</h3>
        <label class="mcp-field">
            <span class="label">transport</span>
            <select name="transport" onChange=${event => actions.transport(event.currentTarget.value)}>
                ${["stdio", "http", "sse", "websocket"].map(value =>
                    html`<option value=${value} selected=${value === mcp.transport}>${value}</option>`)}
            </select>
        </label>
        <${Field} name="name" label="name" placeholder="github" />
        <${Field} name="command" label="command" placeholder="npx (stdio only)" hidden=${!local} />
        <${Field} name="command_args" label="arguments" placeholder="-y @modelcontextprotocol/server-github" hidden=${!local} />
        <${Field} name="url" label="url" placeholder="https://host/mcp (http, sse, websocket)" hidden=${local} />
        <${Field} name="token" label="token" placeholder="bearer token, optional" hidden=${local} />
        <div class="mcp-field mcp-headers-field" hidden=${local}>
            <span class="label">headers</span>
            <div class="mcp-headers-builder">
                ${rows.map((row, index) => html`<div class="mcp-header-row" key=${row.id ?? index}>
                    <input
                        type="text"
                        data-header-key=""
                        aria-label=${`Header name ${index + 1}`}
                        placeholder="Header name (e.g. X-API-Key)"
                        value=${row.name}
                        onInput=${event => actions.updateHeaderRow?.(index, "name", event.currentTarget.value)}
                    />
                    <input
                        type="text"
                        data-header-val=""
                        aria-label=${`Header value ${index + 1}`}
                        placeholder="Header value"
                        value=${row.value}
                        onInput=${event => actions.updateHeaderRow?.(index, "value", event.currentTarget.value)}
                    />
                    <button
                        type="button"
                        class="ghost mcp-header-remove"
                        aria-label=${`Remove header ${index + 1}`}
                        title="Remove header"
                        onClick=${() => actions.removeHeaderRow?.(index)}
                    >✕</button>
                </div>`)}
                <div class="mcp-headers-actions">
                    <button type="button" class="ghost mcp-header-add" onClick=${() => actions.addHeaderRow?.()}>+ Add header</button>
                </div>
                <textarea
                    name="headers"
                    rows="2"
                    class="mcp-env"
                    aria-label="Headers JSON or lines"
                    placeholder=${HEADERS_PLACEHOLDER}
                ></textarea>
            </div>
        </div>
        <label class="mcp-field" hidden=${!local}>
            <span class="label">env (JSON or KEY=VALUE lines)</span>
            <textarea
                name="env"
                rows="3"
                class="mcp-env"
                placeholder=${ENV_PLACEHOLDER}
            ></textarea>
        </label>
        <p class="mcp-message">${mcp.formMessage}</p>
        <div class="modal-row">
            <button type="submit" disabled=${mcp.connecting}>Connect</button>
        </div>
    </form>`;
}


function Servers({ mcp, actions }) {

    if (mcp.loading && !mcp.payload) {
        return html`<div class="mcp">
            <${SkeletonCards} count=${3} label="Loading MCP servers…" />
        </div>`;
    }

    if (mcp.error && !mcp.payload) {
        return html`<div class="mcp">
            <div class="modal-error-row">
                <p class="mcp-error">${mcp.error}</p>
                ${actions.retry ? html`<button type="button" class="ghost" onClick=${() => actions.retry()}>Retry</button>` : null}
            </div>
        </div>`;
    }

    const payload = mcp.payload || {};

    if (!payload.enabled) {
        return html`<div class="mcp">
            <p class="empty">MCP is switched off. Turn MCP_ENABLED on in Settings to reach external servers.</p>
        </div>`;
    }

    const servers = payload.servers || [];
    const tools = payload.tools || [];

    return html`<div class="mcp">
        ${servers.length === 0
            ? html`<p class="empty">No MCP servers are configured. Add one below, or declare it in .mcp.json in the project.</p>`
            : null}
        ${servers.map(server => html`<${ServerRow} key=${server.name} server=${server} mcp=${mcp} actions=${actions} />`)}
        ${(payload.problems || []).map((problem, index) => html`<div class="mcp-error" key=${`p${index}`}>${problem}</div>`)}
        ${tools.length > 0 ? html`<div class="mcp-tools">
            <h3>${`${tools.length} tool${tools.length === 1 ? "" : "s"} available`}</h3>
            ${tools.map(tool => html`<div class="mcp-tool" key=${tool.name}>
                <span class="name">${tool.name}</span>
                <span class="facts">${tool.description || ""}</span>
            </div>`)}
        </div>` : null}
        <${AddForm} mcp=${mcp} actions=${actions} />
    </div>`;
}


function JsonEditor({ mcp, actions }) {

    const message = mcp.configError || mcp.configNotice || "";
    const user = mcp.configTarget === "user";

    return html`<section class="mcp-tab-panel mcp-json-editor" hidden=${mcp.tab !== "json"}>
        <label class="mcp-field mcp-config-target">
            <span class="label">file</span>
            <select onChange=${event => actions.configTarget(event.currentTarget.value)}>
                <option value="workspace" selected=${!user}>This project (.agent/mcp.json)</option>
                <option value="user" selected=${user}>All projects (user config, may use \${secret:NAME})</option>
            </select>
        </label>
        <p class="muted mcp-config-path">${mcp.configPath
            ? `${user ? "User" : "Project"} config: ${mcp.configPath}`
            : "Project MCP config (.agent/mcp.json)"}</p>
        ${mcp.configLoading && !mcp.configPath
            ? html`<${SkeletonLines} rows=${6} label="Loading MCP configuration…" />`
            : html`<textarea
                key=${mcp.configKey}
                class="mcp-raw-json"
                spellcheck=${false}
                aria-label="Raw MCP server JSON"
                defaultValue=${mcp.configText}
            ></textarea>`}
        <button type="button" disabled=${mcp.saving || mcp.configLoading} onClick=${event =>
            actions.save(event.currentTarget.parentElement.querySelector(".mcp-raw-json").value)}>Save JSON</button>
        <p class=${`mcp-config-message${mcp.configError ? " bad" : ""}`}>${message}</p>
    </section>`;
}


export function McpBody({ mcp, actions, project = null }) {

    /* B8 / UI-4.1: picking an overflowing tab keeps it in view */
    const tab = (id, label) => html`<button
        type="button"
        class=${`mcp-tab${mcp.tab === id ? " active" : ""}`}
        onClick=${event => {
            actions.tab(id);
            event.currentTarget.scrollIntoView({ inline: "center", block: "nearest" });
        }}
    >${label}</button>`;

    return html`<div class="mcp-workspace">
        <div class="mcp-tabs">
            ${tab("servers", "Servers")}
            ${tab("catalog", "Catalogue")}
            ${tab("registry", "Registry")}
            ${tab("import", "Import")}
            ${tab("secrets", "Secrets")}
            ${tab("json", "Raw JSON")}
            ${tab("connect", "Connect")}
        </div>
        <div class="mcp-tab-panel" hidden=${mcp.tab !== "servers"}>
            <${Servers} mcp=${mcp} actions=${actions} />
        </div>
        <div class="mcp-tab-panel" hidden=${mcp.tab !== "catalog"}>
            ${mcp.tab === "catalog" ? html`<${Catalog} mcp=${mcp} actions=${actions} project=${project} />` : null}
        </div>
        <div class="mcp-tab-panel" hidden=${mcp.tab !== "registry"}>
            ${mcp.tab === "registry" ? html`<${RegistryPanel} mcp=${mcp} actions=${actions} />` : null}
        </div>
        <div class="mcp-tab-panel" hidden=${mcp.tab !== "import"}>
            ${mcp.tab === "import" ? html`<${ImportPanel} mcp=${mcp} actions=${actions} />` : null}
        </div>
        <div class="mcp-tab-panel" hidden=${mcp.tab !== "secrets"}>
            ${mcp.tab === "secrets" ? html`<${Secrets} mcp=${mcp} actions=${actions} />` : null}
        </div>
        <${JsonEditor} mcp=${mcp} actions=${actions} />
        <div class="mcp-tab-panel" hidden=${mcp.tab !== "connect"}>
            ${mcp.tab === "connect" ? html`<${ConnectPanel} mcp=${mcp} />` : null}
        </div>
    </div>`;
}
