/*
|--------------------------------------------------------------------------
| Preview view
|--------------------------------------------------------------------------
|
| Two tabs. Ports: what is listening on this server, each with Open (the
| path preview, /preview/<port>/), Subdomain (<port>.<PREVIEW_DOMAIN>,
| when one is set), Tunnel (a public address from cloudflared or ngrok)
| and Test API. API test: one request to a port — method, path, headers,
| body — and the answer with its status, time, headers and body.
|--------------------------------------------------------------------------
*/

import { html } from "./dom.js";
import { formatBytes } from "./operator-api.js";
import { SkeletonRows } from "./skeleton-view.js";

export const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];


export function createPreviewState() {

    return {
        data: null,
        error: null,
        tab: "ports",
        manual: "",
        added: [],
        busy: new Set(),
        provider: null,
        copied: null,
        tester: { port: "", method: "GET", path: "/", headers: "", body: "", sending: false, result: null, error: null }
    };
}


/* the detected ports, then the ones typed in, then any with a tunnel */
export function portRows(view) {

    const data = view.data || { ports: [], tunnels: [] };
    const rows = new Map(data.ports.map(entry => [entry.port, entry]));

    for (const port of [...view.added, ...data.tunnels.map(tunnel => tunnel.port)]) {
        if (!rows.has(port)) rows.set(port, { port, addresses: [], allowed: true, reason: null, manual: true });
    }

    return [...rows.values()].sort((a, b) => a.port - b.port);
}


function ModeLine({ data }) {

    const chip = (label, value, on, title) => html`
        <span class=${`preview-mode${on ? " on" : ""}`} title=${title}><b>${label}</b> ${value}</span>`;

    return html`
        <div class="preview-modes">
            ${chip("Path", data.path ? "/preview/<port>/" : "off", Boolean(data.path),
                data.path ? "Trusted apps only: the app runs with the console's origin. Apps that use absolute URLs need their base path set to /preview/<port>/." : "Off: a path preview would run the app with your admin session. Set PREVIEW_PATH_TRUSTED for apps you trust.")}
            ${chip("Subdomain", data.subdomain ? data.subdomain.example : "off", Boolean(data.subdomain),
                data.subdomain ? "The app at the root of its own address." : "Set PREVIEW_DOMAIN in Settings (localhost:<console port> works on this machine).")}
            ${chip("Links", data.public_links ? "public" : "private", !data.public_links,
                data.public_links ? "Subdomains and tunnels open for anyone with the address (PREVIEW_PUBLIC_LINKS)." : "Subdomains and tunnels open only from this dialog.")}
        </div>`;
}


function TunnelLine({ tunnel, view, actions }) {

    const busy = view.busy.has(tunnel.id);

    return html`
        <div class=${`preview-tunnel ${tunnel.status}`}>
            <span class="preview-tunnel-state">${tunnel.provider} · ${tunnel.status}</span>
            ${tunnel.url && html`<code class="preview-tunnel-url" title=${tunnel.url}>${tunnel.url}</code>`}
            ${tunnel.error && html`<span class="preview-tunnel-error">${tunnel.error}</span>`}
            <span class="preview-tunnel-actions">
                ${tunnel.status === "running" && html`
                    <button type="button" class="chip button" onClick=${() => actions.open(tunnel.port, "tunnel", tunnel.id)}>Open</button>
                    <button type="button" class="chip button" title="copy the public address"
                        onClick=${() => actions.copy(tunnel.url)}>${view.copied === tunnel.url ? "Copied" : "Copy"}</button>`}
                <button type="button" class="chip button" disabled=${busy}
                    onClick=${() => actions.stopTunnel(tunnel.id)}>${tunnel.status === "failed" ? "Dismiss" : "Stop"}</button>
            </span>
        </div>`;
}


function PortRow({ entry, view, actions }) {

    const data = view.data;
    const tunnels = data.tunnels.filter(tunnel => tunnel.port === entry.port);
    const starting = view.busy.has(`tunnel:${entry.port}`);
    const where = entry.addresses.length > 0 ? entry.addresses.join(", ") : entry.manual ? "added by hand" : "";

    return html`
        <li class="preview-port">
            <div class="preview-port-head">
                <strong class="preview-port-number">:${entry.port}</strong>
                <span class="preview-port-meta">${where}</span>
            </div>
            ${entry.allowed
                ? html`
                    <div class="preview-port-actions">
                        <button type="button" class="chip button" disabled=${!data.path}
                            title=${data.path ? `open /preview/${entry.port}/ in a new tab` : "path previews are off (PREVIEW_PATH_TRUSTED)"}
                            onClick=${() => actions.open(entry.port, "path")}>Open</button>
                        <button type="button" class="chip button" disabled=${!data.subdomain}
                            title=${data.subdomain ? `open ${entry.port}.${data.subdomain.domain}` : "set PREVIEW_DOMAIN to use subdomains"}
                            onClick=${() => actions.open(entry.port, "subdomain")}>Subdomain</button>
                        <button type="button" class="chip button" disabled=${starting}
                            title="a public https address through ${view.provider || data.provider}"
                            onClick=${() => actions.startTunnel(entry.port)}>${starting ? "Starting…" : "Tunnel"}</button>
                        <button type="button" class="chip button" onClick=${() => actions.testPort(entry.port)}>Test API</button>
                    </div>`
                : html`<p class="preview-port-note">${entry.reason}</p>`}
            ${tunnels.map(tunnel => html`<${TunnelLine} key=${tunnel.id} tunnel=${tunnel} view=${view} actions=${actions} />`)}
        </li>`;
}


function PortsPanel({ view, actions }) {

    const data = view.data;
    const all = portRows(view);
    const rows = all.filter(entry => entry.allowed);
    const refused = all.filter(entry => !entry.allowed);
    const provider = view.provider || data.provider;

    return html`
        <section class="preview-panel" role="tabpanel" aria-label="Ports">
            <${ModeLine} data=${data} />

            <div class="preview-toolbar">
                <form class="preview-add" onSubmit=${event => { event.preventDefault(); actions.addPort(); }}>
                    <input type="number" min="1" max="65535" inputmode="numeric" placeholder="Port" aria-label="Port to add"
                        value=${view.manual} onInput=${event => actions.setManual(event.currentTarget.value)} />
                    <button type="submit" class="chip button">Add</button>
                </form>
                <div class="segmented preview-provider" role="radiogroup" aria-label="Tunnel provider">
                    ${data.providers.map(name => html`
                        <button type="button" class="segment" role="radio" aria-checked=${provider === name ? "true" : "false"}
                            onClick=${() => actions.setProvider(name)}>${name}</button>`)}
                </div>
            </div>

            ${rows.length === 0
                ? html`<p class="preview-empty">${data.detected
                    ? "Nothing is listening yet. Start the app (or ask the agent to), and it shows up here."
                    : "This system does not report listening ports; add the app's port above."}</p>`
                : html`<ul class="preview-ports">${rows.map(entry => html`<${PortRow} key=${entry.port} entry=${entry} view=${view} actions=${actions} />`)}</ul>`}

            ${refused.length > 0 && html`
                <p class="preview-refused" title=${refused.map(entry => entry.reason).join("\n")}>
                    Not openable: ${refused.map(entry => `:${entry.port}`).join(", ")}
                </p>`}

            <p class="preview-hint">Allowed ports: <code>${data.ports_setting}</code> (PREVIEW_PORTS). A tunnel needs ${provider} installed on this server.</p>
        </section>`;
}


function statusTone(status) {
    if (status >= 500) return "bad";
    if (status >= 400) return "warn";
    return status >= 200 && status < 400 ? "good" : "";
}


/* JSON is shown indented; anything else as it came */
export function prettyBody(text) {

    if (typeof text !== "string" || !/^\s*[{[]/.test(text)) return text;

    try {
        return JSON.stringify(JSON.parse(text), null, 2);
    } catch {
        return text;
    }
}


function TesterResult({ result }) {

    return html`
        <div class="preview-result">
            <div class="preview-result-head">
                <span class=${`preview-status ${statusTone(result.status)}`}>${result.status} ${result.status_text}</span>
                <span>${result.duration_ms} ms</span>
                <span>${formatBytes(result.size)}${result.truncated ? " (cut)" : ""}</span>
            </div>
            <details class="preview-result-headers">
                <summary>Headers (${result.headers.length})</summary>
                <dl>${result.headers.map(header => html`<dt>${header.name}</dt><dd>${header.value}</dd>`)}</dl>
            </details>
            ${result.binary
                ? html`<p class="preview-hint">Binary body, not shown.</p>`
                : html`<pre class="preview-result-body">${prettyBody(result.body) || "(empty body)"}</pre>`}
        </div>`;
}


function TesterPanel({ view, actions }) {

    const tester = view.tester;
    const ports = portRows(view).filter(entry => entry.allowed);
    const withBody = !["GET", "HEAD"].includes(tester.method);
    const set = field => event => actions.setTester(field, event.currentTarget.value);

    return html`
        <section class="preview-panel" role="tabpanel" aria-label="API test">
            <form class="preview-request" onSubmit=${event => { event.preventDefault(); actions.send(); }}>
                <div class="preview-request-line">
                    <input class="preview-request-port" type="number" min="1" max="65535" inputmode="numeric" placeholder="Port"
                        aria-label="Port" list="previewPortList" value=${tester.port} onInput=${set("port")} />
                    <datalist id="previewPortList">${ports.map(entry => html`<option value=${entry.port} />`)}</datalist>
                    <select aria-label="Method" value=${tester.method} onChange=${set("method")}>
                        ${METHODS.map(method => html`<option value=${method}>${method}</option>`)}
                    </select>
                    <input class="preview-request-path" type="text" spellcheck="false" placeholder="/api/…" aria-label="Path"
                        value=${tester.path} onInput=${set("path")} />
                    <button type="submit" class="primary" disabled=${tester.sending}>${tester.sending ? "Sending…" : "Send"}</button>
                </div>
                <label class="preview-field">
                    <span>Headers <small>one per line, Name: value</small></span>
                    <textarea rows="3" spellcheck="false" placeholder="Authorization: Bearer …" value=${tester.headers} onInput=${set("headers")}></textarea>
                </label>
                ${withBody && html`
                    <label class="preview-field">
                        <span>Body</span>
                        <textarea rows="5" spellcheck="false" placeholder='{"name": "value"}' value=${tester.body} onInput=${set("body")}></textarea>
                    </label>`}
            </form>
            ${tester.error && html`<p class="preview-error" role="alert">${tester.error}</p>`}
            ${tester.result && html`<${TesterResult} result=${tester.result} />`}
        </section>`;
}


export function PreviewBody({ view, actions }) {

    if (!view.data) {
        return view.error
            ? html`<p class="preview-error" role="alert">${view.error}</p>`
            : html`<${SkeletonRows} count=${3} compact=${true} label="Looking for listening ports…" />`;
    }

    const tab = (id, label) => html`
        <button type="button" role="tab" class=${`mcp-tab${view.tab === id ? " active" : ""}`} aria-selected=${view.tab === id ? "true" : "false"}
            onClick=${() => actions.tab(id)}>${label}</button>`;

    return html`
        <div class="preview">
            <div class="mcp-tabs" role="tablist" aria-label="Preview">
                ${tab("ports", "Ports")}
                ${tab("tester", "API test")}
            </div>
            ${view.error && html`<p class="preview-error" role="alert">${view.error}</p>`}
            ${view.tab === "ports" ? html`<${PortsPanel} view=${view} actions=${actions} />` : html`<${TesterPanel} view=${view} actions=${actions} />`}
        </div>`;
}
