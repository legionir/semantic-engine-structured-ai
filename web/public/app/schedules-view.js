/*
|--------------------------------------------------------------------------
| Schedules view (roadmap P5-07)
|--------------------------------------------------------------------------
|
| The scheduled jobs: each with its cron in its time zone, project, next
| run, last result and history, and Run now / On-Off / Webhook / Delete.
| "New job" opens the form; a webhook's secret is shown once, when it is
| turned on, with the address to give GitHub or a CI system.
|--------------------------------------------------------------------------
*/

import { html } from "./dom.js";
import { SkeletonRows } from "./skeleton-view.js";
import { cronProblem, cronText } from "./cron-text.js";

export const APPROVAL_MODES = Object.freeze([
    ["deny", "Refuse"],
    ["auto", "Approve"],
    ["prompt", "Ask me"]
]);

export const THRESHOLDS = Object.freeze([
    ["medium", "low-risk calls run"],
    ["high", "low and medium run"],
    ["all", "every call"]
]);


export function emptyForm(timezone = "UTC", projectId = "") {

    return { name: "", project_id: projectId, cron: "0 9 * * *", timezone, task: "", missed: "skip", mode: "deny", threshold: "medium" };
}


export function createSchedulesState() {

    return { data: null, error: null, form: null, saving: false, busy: new Set(), confirmDelete: null, secret: null, copied: false };
}


/* "2026-11-26T02:00:00.000Z" in the job's zone: "Thu 26 Nov, 05:30" */
export function whenIn(iso, timezone) {

    if (!iso) return "—";

    try {
        return new Intl.DateTimeFormat("en-GB", { timeZone: timezone || "UTC", weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(iso));
    } catch {
        return iso;
    }
}


function projectName(projects, id) {

    return (projects || []).find(project => project.id === id)?.name || id;
}


function Select({ value, options, onChange, label }) {

    return html`<select aria-label=${label} value=${value} onChange=${event => onChange(event.target.value)}>
        ${options.map(([id, text]) => html`<option value=${id} selected=${id === value}>${text}</option>`)}
    </select>`;
}


function JobForm({ view, projects, actions }) {

    const form = view.form;
    const set = field => value => actions.setField(field, value);
    /* W4-7: what is wrong with the cron as typed, or the server's 400 for it */
    const problem = cronProblem(form.cron) || view.cronError || null;
    const input = (field, label, placeholder = "") => html`
        <label class="schedule-field"><span>${label}</span>
            <input type="text" value=${form[field]} placeholder=${placeholder} onInput=${event => set(field)(event.target.value)} />
        </label>`;

    return html`
        <form class="schedule-form" onSubmit=${event => { event.preventDefault(); actions.create(); }}>
            ${input("name", "Name", "Nightly tests")}
            <label class="schedule-field"><span>Project</span>
                <${Select} label="Project" value=${form.project_id} onChange=${set("project_id")}
                    options=${(projects || []).map(project => [project.id, project.name || project.id])} />
            </label>
            <label class="schedule-field"><span>Cron</span>
                <input type="text" value=${form.cron} placeholder="minute hour day month weekday" aria-invalid=${String(Boolean(problem))}
                    aria-describedby="scheduleCronNote" onInput=${event => actions.setCron(event.target.value)} />
                <small id="scheduleCronNote" class=${`schedule-cron-note${problem ? " bad" : ""}`} role=${problem ? "alert" : null}>${problem || cronText(form.cron) || "Custom schedule"}</small>
            </label>
            ${input("timezone", "Time zone", "Asia/Tehran")}
            <label class="schedule-field wide"><span>Task</span>
                <textarea rows="3" placeholder="What the agent should do; the run does not see other conversations."
                    value=${form.task} onInput=${event => set("task")(event.target.value)}></textarea>
            </label>
            <label class="schedule-field"><span>Approvals</span>
                <${Select} label="Approvals" value=${form.mode} onChange=${set("mode")} options=${APPROVAL_MODES} />
            </label>
            <label class="schedule-field"><span>Without asking</span>
                <${Select} label="Without asking" value=${form.threshold} onChange=${set("threshold")} options=${THRESHOLDS} />
            </label>
            <label class="schedule-field"><span>Missed run</span>
                <${Select} label="Missed run" value=${form.missed} onChange=${set("missed")} options=${[["skip", "Skip it"], ["run_once", "Run once later"]]} />
            </label>
            <p class="schedule-hint wide">Cron examples: <code>0 9 * * mon-fri</code> weekdays 09:00 · <code>30 2 * * *</code> daily 02:30 · <code>@hourly</code></p>
            <div class="schedule-form-actions wide">
                <button type="button" class="chip button" onClick=${actions.closeForm}>Cancel</button>
                <button type="submit" class="chip button primary" disabled=${view.saving || Boolean(problem)}>${view.saving ? "Saving…" : "Create"}</button>
            </div>
        </form>`;
}


function SecretNotice({ view, actions }) {

    const secret = view.secret;

    return html`
        <div class="schedule-secret" role="status">
            <b>Webhook on for “${secret.name}”. The secret is shown only now.</b>
            <span>POST to <code>${secret.url}</code> with header <code>X-Hub-Signature-256: sha256=HMAC(secret, body)</code> (GitHub does this when the secret is set).</span>
            <code class="schedule-secret-value">${secret.secret}</code>
            <span class="schedule-secret-actions">
                <button type="button" class="chip button" onClick=${actions.copySecret}>${view.copied ? "Copied" : "Copy secret"}</button>
                <button type="button" class="chip button" onClick=${actions.dismissSecret}>Done</button>
            </span>
        </div>`;
}


function History({ job }) {

    if (!job.history.length) return null;

    return html`
        <details class="schedule-history">
            <summary>History (${job.history.length})</summary>
            <ol>
                ${job.history.slice().reverse().map(entry => html`
                    <li class=${`schedule-run ${entry.status}`}>
                        <span>${whenIn(entry.at, job.timezone)}</span>
                        <b>${entry.status}</b>
                        <span>${entry.trigger}</span>
                        ${entry.detail && html`<span class="schedule-run-detail" title=${entry.detail}>${entry.detail}</span>`}
                    </li>`)}
            </ol>
        </details>`;
}


function Job({ job, view, projects, canEdit, actions }) {

    const busy = view.busy.has(job.id);
    const last = job.last_run;

    return html`
        <li class=${`schedule-job${job.enabled ? "" : " off"}`}>
            <div class="schedule-job-head">
                <b class="schedule-job-name" title=${job.task}>${job.name}</b>
                <span class=${`schedule-state ${job.running ? "running" : job.enabled ? "on" : "off"}`}>${job.running ? "running" : job.enabled ? "on" : "off"}</span>
            </div>
            <div class="schedule-job-meta">
                ${cronText(job.cron) ? html`<span class="schedule-cron-text" title=${job.cron}>${cronText(job.cron)}</span>` : null}<code>${job.cron}</code><span>${job.timezone}</span><span>${projectName(projects, job.project_id)}</span>
                <span title="approvals above the threshold">approvals: ${job.approval.mode}/${job.approval.threshold}</span>
                ${job.webhook && html`<span>webhook</span>`}
            </div>
            <div class="schedule-job-meta">
                <span>Next: ${job.enabled ? whenIn(job.next_run_at, job.timezone) : "—"}</span>
                ${last && html`<span class=${`schedule-run ${last.status}`}>Last: ${last.status} · ${whenIn(last.at, job.timezone)}</span>`}
            </div>
            <${History} job=${job} />
            <div class="schedule-job-actions">
                <button type="button" class="chip button" disabled=${busy || job.running} onClick=${() => actions.runNow(job.id)}>Run now</button>
                ${canEdit && html`
                    <button type="button" class="chip button" disabled=${busy} onClick=${() => actions.toggle(job)}>${job.enabled ? "Turn off" : "Turn on"}</button>
                    <button type="button" class="chip button" disabled=${busy} onClick=${() => actions.webhook(job)}>${job.webhook ? "Webhook off" : "Webhook"}</button>
                    <button type="button" class=${`chip button${view.confirmDelete === job.id ? " danger" : ""}`} disabled=${busy}
                        onClick=${() => actions.remove(job.id)}>${view.confirmDelete === job.id ? "Delete?" : "Delete"}</button>`}
            </div>
        </li>`;
}


export function SchedulesBody({ view, projects, actions }) {

    const data = view.data;
    const canEdit = Boolean(data && data.can_edit);

    return html`
        <div class="schedules">
            <div class="schedule-toolbar">
                <span class="schedule-hint">A job sends its task to its project's conversation on schedule, with its own approval rules.</span>
                <span>
                    <button type="button" class="chip button" onClick=${actions.refresh}>Refresh</button>
                    ${canEdit && !view.form && html`<button type="button" class="chip button primary" onClick=${actions.openForm}>New job</button>`}
                </span>
            </div>
            ${view.error && html`<p class="schedule-error" role="alert">${view.error}</p>`}
            ${view.secret && html`<${SecretNotice} view=${view} actions=${actions} />`}
            ${view.form && html`<${JobForm} view=${view} projects=${projects} actions=${actions} />`}
            ${!data ? html`<${SkeletonRows} count=${3} compact />`
                : data.jobs.length === 0 ? html`<p class="schedule-empty">No scheduled jobs yet. The agent can create one too (“run the tests every night at 2”).</p>`
                    : html`<ul class="schedule-jobs">
                        ${data.jobs.map(job => html`<${Job} key=${job.id} job=${job} view=${view} projects=${projects} canEdit=${canEdit} actions=${actions} />`)}
                    </ul>`}
        </div>`;
}
