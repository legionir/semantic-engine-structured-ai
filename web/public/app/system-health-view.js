/*
|--------------------------------------------------------------------------
| System → Server card (M5-6 / B6 / U3)
|--------------------------------------------------------------------------
|
| The top of the System modal: the server's health with WHY it is
| degraded (each project that is degraded or down, with its last error),
| and how terminal commands run — a badge per sandbox mode, red for test
| mode, amber when commands are disabled. Read from /api/health
| (state.gatewayHealth), the same answer the header chip shows.
|--------------------------------------------------------------------------
*/

import { html } from "./dom.js";
import { sandboxNotice } from "./sandbox-notice.js";


/* the badge for /api/health's sandbox: { tone, text } */
export function sandboxBadge(sandbox) {

    if (!sandbox || typeof sandbox !== "object" || !sandbox.mode) return null;

    if (sandbox.mode === "test") return { tone: "bad", text: "Test mode — no isolation" };
    if (sandbox.terminal === false) return { tone: "warn", text: `${sandbox.mode} — terminal commands disabled` };
    if (sandbox.isolated === true) return { tone: "ok", text: `${sandbox.mode} — isolated${sandbox.network ? `, network ${sandbox.network}` : ""}` };

    return { tone: "warn", text: `${sandbox.mode} — not isolated` };
}


/* the projects that make the server degraded, with their last error */
export function degradedCauses(health) {

    return Object.values(health?.projects || {})
        .filter(item => item && (item.status === "degraded" || item.status === "down"))
        .map(item => ({
            id: item.project_id,
            status: item.status,
            message: item.last_error ? String(item.last_error.message || item.last_error) : "no error recorded"
        }));
}


export function ServerHealthCard({ health }) {

    if (!health) return html`<section class="system-health"><h3 class="system-section-title">Server</h3><p class="muted">Loading…</p></section>`;

    const causes = degradedCauses(health);
    const badge = sandboxBadge(health.sandbox);
    const notice = sandboxNotice(health);

    return html`<section class="system-health" data-testid="system-health">
        <h3 class="system-section-title">Server</h3>
        <p class=${`system-health-status health-${health.status}`}>
            ${`Server: ${health.status}`}
            ${badge ? html`<span class=${`system-sandbox-badge tone-${badge.tone}`} data-testid="sandbox-badge">${`Sandbox: ${badge.text}`}</span>` : null}
        </p>
        ${notice && notice.tone === "danger" ? html`<p class="system-sandbox-warning" role="alert">${notice.text}</p>` : null}
        ${causes.length > 0 ? html`<ul class="system-health-causes">
            ${causes.map(item => html`<li key=${item.id} class=${`health-${item.status}`}>
                <strong>${item.id}</strong>${` ${item.status}: ${item.message}`}
            </li>`)}
        </ul>` : health.status !== "ok" ? html`<p class="muted">No project reported a cause.</p>` : null}
    </section>`;
}
