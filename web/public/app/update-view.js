/*
|--------------------------------------------------------------------------
| Self-update (agent/update)
|--------------------------------------------------------------------------
|
| UpdateSection  the Update part of the System modal (admin): the running
|                and the latest version, the changes in between, what
|                blocks an update, Update now / Go back / Restart, and the
|                progress of one in flight (it can be cancelled until the
|                restart).
| UpdateBanner   the line above the chat: a new version is available
|                (admin, dismissable), the server is updating (everyone:
|                why new tasks wait), or a new version is running and this
|                page should reload.
|
| The server sends update:status as an update moves on; the snapshot
| carries the same summary and the version the server runs.
*/

import { state, touch } from "./store.js";
import { html, mount } from "./dom.js";
import { el } from "./console-core.js";
import { apiRequest, confirmDialog } from "./operator-api.js";


const PHASES = {
    fetching: "Getting the new version…",
    installing: "Installing the new version…",
    verifying: "Trying the new version…",
    waiting: "Waiting for the running tasks to finish…",
    restarting: "Restarting…"
};

const OUTCOMES = {
    done: "done",
    rolled_back: "rolled back: the previous version is running",
    failed: "failed",
    cancelled: "cancelled"
};

const DISMISSED = "structured-ai.update.dismissed";


function view() {

    if (!state.updateView) state.updateView = { data: null, error: null, busy: false };

    return state.updateView;
}


function clock(at) {

    return at ? new Date(at).toLocaleString() : "";
}


function versionLabel(item) {

    if (!item) return "";

    return [item.version ? `v${item.version}` : null, item.short, item.branch ? `(${item.branch})` : null].filter(Boolean).join(" ");
}


function workLine(work) {

    if (!work) return "";

    const parts = [];

    if (work.running) parts.push(`${work.running} task(s) running`);
    if (work.queued) parts.push(`${work.queued} queued message(s)`);
    if (work.discussions) parts.push("a discussion");
    if (work.approvals) parts.push(`${work.approvals} waiting for approval`);

    return parts.join(" · ");
}


function Progress({ job, actions, busy }) {

    return html`
        <div class="update-progress" role="status" aria-live="polite">
            <strong>${job.kind === "restart" ? "Restart" : job.kind === "rollback" ? "Going back" : "Update"}: ${PHASES[job.phase] || job.phase}</strong>
            ${job.message ? html`<span class="muted">${job.message}</span>` : null}
            ${job.phase === "waiting" && workLine(job.work) ? html`<span class="muted">${workLine(job.work)}${job.stop_running ? " · stopping them" : " · new tasks wait until the restart"}</span>` : null}
            ${job.phase !== "restarting" ? html`<button type="button" class="ghost" disabled=${busy} onClick=${actions.cancel}>Cancel</button>` : null}
        </div>
    `;
}


export function UpdateSection({ view: current, actions, live = null, serverChanged = false }) {

    const data = current.data;

    if (serverChanged) {
        return html`<section class="update-section"><h3 class="system-section-title">Update</h3>
            <p class="update-line">The new version is running. <button type="button" onClick=${() => location.reload()}>Reload</button></p></section>`;
    }

    if (!data) {
        return html`<section class="update-section"><h3 class="system-section-title">Update</h3><p class="muted">${current.error || "Loading…"}</p></section>`;
    }

    if (!data.supported) {
        return html`<section class="update-section"><h3 class="system-section-title">Update</h3><p class="muted">${data.reason}</p></section>`;
    }

    const latest = data.latest;
    /* the live event is newer than the last request (the server may be restarting) */
    const job = live ? (live.job ? { ...data.job, ...live.job } : null) : data.job;
    const blocked = data.blockers.length > 0;
    const last = data.last;

    return html`
        <section class="update-section">
            <h3 class="system-section-title">Update</h3>
            <p class="update-line">
                Running <strong>${versionLabel(data.running)}</strong>
                ${data.files_changed ? html` · <span class="warning-text">the files on disk changed since it started: restart to use them</span>` : null}
            </p>
            ${data.available && latest ? html`
                <div class="update-line">
                    New version: <strong>${versionLabel({ version: latest.version, short: latest.short, branch: latest.ref })}</strong>${" · "}${latest.total} change${latest.total === 1 ? "" : "s"}${latest.dependencies_changed ? " · new dependencies (npm ci)" : ""}
                    ${latest.commits.length > 0 ? html`
                        <details class="update-changes">
                            <summary>What changed</summary>
                            <ul>${latest.commits.map(item => html`<li key=${item.sha}><code>${item.sha.slice(0, 7)}</code> ${item.subject}</li>`)}</ul>
                            ${latest.total > latest.commits.length ? html`<p class="muted">and ${latest.total - latest.commits.length} more</p>` : null}
                        </details>
                    ` : null}
                </div>
            ` : html`
                <p class="update-line muted">
                    ${data.check_error ? html`<span class="warning-text">Could not look for a new version: ${data.check_error}</span>`
                        : !data.checked_at ? "Not checked yet."
                        : data.relation === "none" ? (data.channel === "release" ? "No release has been published yet (UPDATE_CHANNEL=release)." : "The followed branch was not found.")
                        : data.relation === "ahead" ? `This installation is ahead of ${data.channel === "release" ? "the latest release" : data.branch}.`
                        : "This is the latest version."}
                    ${data.checked_at ? ` · checked ${clock(data.checked_at)}` : ""}
                    · follows ${data.channel === "release" ? "releases" : `branch ${data.branch}`}
                </p>
            `}
            ${blocked ? html`
                <ul class="update-blockers">
                    ${data.blockers.map(item => html`<li key=${item.code}><strong>${item.message}</strong>${item.hint ? html`<br /><span class="muted">${item.hint}</span>` : null}</li>`)}
                </ul>
            ` : null}
            ${job ? html`<${Progress} job=${job} actions=${actions} busy=${current.busy} />` : null}
            ${!job && last && last.status !== "done" ? html`
                <p class="update-line warning-text">Last ${last.kind}: ${OUTCOMES[last.status] || last.status}${last.error && last.status !== "cancelled" ? ` — ${last.error}` : ""}</p>
            ` : null}
            ${!job && last && last.status === "done" && last.finished_at ? html`
                <p class="update-line muted">Last ${last.kind} done ${clock(last.finished_at)}${last.to?.commit ? ` (${last.to.commit.slice(0, 7)})` : ""}.</p>
            ` : null}
            ${current.error ? html`<p class="mcp-error">${current.error}</p>` : null}
            <div class="update-actions">
                <button type="button" class="ghost" disabled=${current.busy || Boolean(job)} onClick=${actions.check}>Check now</button>
                <button
                    type="button"
                    class="primary"
                    disabled=${current.busy || Boolean(job) || !data.available || blocked || !data.can_restart}
                    title=${data.can_restart ? "Install the new version and restart the console" : "only a console started with --serve can restart itself"}
                    onClick=${actions.apply}
                >Update now</button>
                ${data.previous ? html`
                    <button type="button" class="ghost" disabled=${current.busy || Boolean(job)} onClick=${actions.rollback}>Go back to ${data.previous.short}</button>
                ` : null}
                <button type="button" class="ghost" disabled=${current.busy || Boolean(job) || !data.can_restart} onClick=${actions.restart}>Restart</button>
            </div>
            ${data.warnings.length > 0 ? html`<ul class="update-notes muted">${data.warnings.map(item => html`<li key=${item}>${item}</li>`)}</ul>` : null}
        </section>
    `;
}


export async function refreshUpdate() {

    const current = view();
    const result = await apiRequest("/api/update");

    if (result.ok) {
        current.data = result.payload;
        current.error = null;
    } else if (result.status !== 0) {
        current.error = result.error;
    }

    touch("update");
}


async function send(path, json) {

    const current = view();

    current.busy = true;
    current.error = null;
    touch("update");

    const result = await apiRequest(path, { json: json || {} });

    current.busy = false;

    if (result.ok) current.data = result.payload;
    else current.error = result.error;

    touch("update");

    return result.ok;
}


/* the choice that matters when tasks run: wait for them, or stop them */
async function confirmRestart(message, title, confirmLabel) {

    const label = document.createElement("label");
    const box = document.createElement("input");

    box.type = "checkbox";
    label.className = "update-stop-choice";
    label.append(box, " Stop the running tasks instead of waiting for them");

    const sure = await confirmDialog(message, { title, confirmLabel, extra: label });

    return sure ? { stop_running: box.checked } : null;
}


export const updateActions = {

    check: () => send("/api/update/check"),

    async apply() {

        const latest = view().data?.latest;
        const commit = latest?.commit;
        if (!commit) {
            view().error = "Check for an update before approving a commit.";
            touch("update");
            return;
        }
        const choice = await confirmRestart(
            `Install ${latest.ref} (${commit}) and restart the console? It is installed and tried first; new tasks wait, running ones finish, then the console restarts. If the new version does not start, the current one comes back by itself.`,
            "Update",
            "Update now"
        );

        if (choice) await send("/api/update/apply", { ...choice, expected_commit: commit });
    },

    async rollback() {

        const previous = view().data?.previous;
        const choice = await confirmRestart(`Go back to ${previous ? previous.short : "the previous version"} and restart the console?`, "Go back", "Go back");

        if (choice) await send("/api/update/rollback", choice);
    },

    async restart() {

        const choice = await confirmRestart("Restart the console? Running tasks finish first.", "Restart", "Restart");

        if (choice) await send("/api/update/restart", choice);
    },

    cancel: () => send("/api/update/cancel")
};


/* ---------------------------------------------------------------- banner */


function dismissed() {

    try {
        return localStorage.getItem(DISMISSED) || "";
    } catch {
        return "";
    }
}


export function UpdateBanner({ state: current, actions }) {

    if (current.serverChanged) {
        return html`
            <div class="update-banner" role="status">
                <span>A new version of the console is running.</span>
                <span class="spacer"></span>
                <button type="button" onClick=${actions.reload}>Reload</button>
            </div>
        `;
    }

    const update = current.update;

    if (!update) return null;

    if (update.job) {
        return html`
            <div class="update-banner" role="status" aria-live="polite">
                <span>Server ${update.job.kind === "restart" ? "restart" : "update"}: ${PHASES[update.job.phase] || update.job.phase}${update.job.phase === "waiting" ? " New tasks start after the restart." : ""}</span>
            </div>
        `;
    }

    /* the rest is for the admin, who can act on it */
    if (!current.consoleAdmin) return null;

    const key = update.available && update.latest ? update.latest.short : update.last && update.last.status !== "done" ? `last:${update.last.status}:${update.last.error}` : null;

    if (!key || key === current.updateDismissed) return null;

    return html`
        <div class="update-banner" role="status">
            ${update.available && update.latest
                ? html`<span>New version available: <strong>${update.latest.version ? `v${update.latest.version} ` : ""}${update.latest.ref} ${update.latest.short}</strong></span>`
                : html`<span class="warning-text">The last ${update.last.kind} ${OUTCOMES[update.last.status] || update.last.status}${update.last.error && update.last.status !== "cancelled" ? `: ${update.last.error}` : ""}</span>`}
            <span class="spacer"></span>
            <button type="button" onClick=${actions.open}>Details</button>
            <button type="button" class="ghost" title="Hide until the next version" aria-label="Hide" onClick=${() => actions.dismiss(key)}>×</button>
        </div>
    `;
}


export function initUpdateBanner({ openSystem }) {

    const host = el("updateBanner");

    if (!host) return;

    state.updateDismissed = dismissed();

    const actions = {
        reload: () => location.reload(),
        open: () => openSystem(),
        dismiss(key) {
            state.updateDismissed = key;
            try {
                localStorage.setItem(DISMISSED, key);
            } catch {
                /* private mode: hidden for this page only */
            }
            touch("update");
        }
    };

    mount(host, () => UpdateBanner({ state, actions }), ["update", "system"]);
}
