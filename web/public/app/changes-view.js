/*
|--------------------------------------------------------------------------
| Changes view
|--------------------------------------------------------------------------
|
| What one task changed, file by file (roadmap P3-09, reviewed per file):
|
|   runs        the recorded tasks, newest first, as a row of tabs
|   totals      files, lines added, lines removed, and how many files
|               are accepted, still pending or rejected
|   filter      All / Pending / Accepted / Rejected
|   file cards  status, path, +added −removed, the file's own diff on
|               request, and Accept / Reject / Open. Reject puts the file
|               back as it was before the task; a file changed again since
|               asks before it is overwritten.
|
| Pure: the state and the actions come from changes-controller.js.
*/

import { html } from "./dom.js";
import { SkeletonLines, SkeletonRows } from "./skeleton-view.js";


export const DECISION_FILTERS = Object.freeze(["all", "pending", "accepted", "rejected"]);

const STATUS_WORD = { A: "added", M: "modified", D: "deleted", T: "type changed" };


export function createChangesState() {

    return {
        runs: [],
        root: null,
        enabled: null,
        loading: false,
        error: null,
        selected: null,
        diff: null,
        diffLoading: false,
        filter: "all",
        open: new Set(),
        busy: new Set(),
        conflicts: new Map(),
        notice: null,
        /* UI-2.6: null until the first answer, false when the folder has
           no repository (the empty state then offers to create one) */
        gitReady: null,
        gitCreating: false
    };
}


/* "diff --git a/x b/y" sections of a patch, by the path after b/ */
export function splitPatch(patch) {

    const sections = new Map();
    let current = null;

    for (const line of String(patch || "").split("\n")) {

        const header = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);

        if (header) {
            current = [];
            sections.set(header[2], current);
            continue;
        }

        if (current) current.push(line);
    }

    return sections;
}


/* the section of one file; the patch paths may carry the repository prefix */
export function patchFor(sections, filePath) {

    if (sections.has(filePath)) return sections.get(filePath);

    for (const [key, lines] of sections) {
        if (key.endsWith(`/${filePath}`)) return lines;
    }

    return null;
}


/* [{ kind: hunk|add|del|ctx|note, number, text }] of one file's section */
export function diffLines(section) {

    const rows = [];
    let oldLine = 0;
    let newLine = 0;

    for (const line of section || []) {

        const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/.exec(line);

        if (hunk) {
            oldLine = Number(hunk[1]);
            newLine = Number(hunk[2]);
            rows.push({ kind: "hunk", number: "", text: line });
            continue;
        }

        if (rows.length === 0) continue;   /* index, ---, +++, mode lines */

        if (line.startsWith("+")) rows.push({ kind: "add", number: newLine++, text: line.slice(1) });
        else if (line.startsWith("-")) rows.push({ kind: "del", number: oldLine++, text: line.slice(1) });
        else if (line.startsWith("\\")) rows.push({ kind: "note", number: "", text: line.slice(2) });
        else if (line.startsWith(" ")) {
            rows.push({ kind: "ctx", number: newLine++, text: line.slice(1) });
            oldLine++;
        }
    }

    return rows;
}


export function changeTotals(files) {

    const list = files || [];
    const count = decision => list.filter(file => (file.decision || "pending") === decision).length;

    return {
        files: list.length,
        added: list.reduce((sum, file) => sum + (file.added || 0), 0),
        removed: list.reduce((sum, file) => sum + (file.removed || 0), 0),
        pending: count("pending"),
        accepted: count("accepted"),
        rejected: count("rejected")
    };
}


function languageOf(filePath) {

    const name = String(filePath).split("/").pop();
    const dot = name.lastIndexOf(".");

    return dot > 0 ? name.slice(dot + 1).toUpperCase().slice(0, 6) : "";
}


function runLabel(run) {

    const at = run.created_at ? new Date(run.created_at) : null;

    if (!at || Number.isNaN(at.getTime())) return run.run_id;

    return at.toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}


function RunTabs({ view, actions }) {

    return html`<div class="changes-runs" role="tablist" aria-label="Tasks">
        ${view.runs.map(run => html`<button
            type="button"
            role="tab"
            key=${run.run_id}
            class="changes-run"
            aria-selected=${view.selected === run.run_id ? "true" : "false"}
            title=${run.run_id}
            onClick=${() => actions.select(run.run_id)}
        >
            <span class="changes-run-when">${runLabel(run)}${run.after ? "" : " · running"}</span>
            <span class="changes-run-id">${run.run_id}</span>
        </button>`)}
    </div>`;
}


function Totals({ totals }) {

    const lines = totals.added + totals.removed;
    const share = lines === 0 ? 0 : Math.round((totals.added / lines) * 100);

    return html`
        <div class="changes-stats">
            <div class="stat-card"><span class="stat-label">Files</span><strong>${totals.files}</strong></div>
            <div class="stat-card added"><span class="stat-label">Added</span><strong>+${totals.added}</strong></div>
            <div class="stat-card removed"><span class="stat-label">Removed</span><strong>−${totals.removed}</strong></div>
        </div>
        <div class="changes-balance">
            <div class="changes-balance-head">
                <span>Change balance</span>
                <span class="muted">${lines === 0 ? "no line changes" : `${share}% additions`}</span>
            </div>
            <progress class="changes-balance-bar" max="100" value=${share} aria-label=${`${share}% of the changed lines are additions`}></progress>
            <div class="changes-balance-foot muted">
                <span>Accepted: ${totals.accepted}</span>
                <span>Pending: ${totals.pending}</span>
                <span>Rejected: ${totals.rejected}</span>
            </div>
        </div>
    `;
}


function Filters({ view, totals, actions }) {

    const counts = { all: totals.files, pending: totals.pending, accepted: totals.accepted, rejected: totals.rejected };

    return html`<div class="changes-filters" role="group" aria-label="Show">
        ${DECISION_FILTERS.map(name => html`<button
            type="button"
            key=${name}
            class="filter-pill"
            aria-pressed=${view.filter === name ? "true" : "false"}
            onClick=${() => actions.filter(name)}
        >${name.charAt(0).toUpperCase() + name.slice(1)} <span class="filter-count">${counts[name]}</span></button>`)}
    </div>`;
}


export function DiffBlock({ rows, truncated = false }) {

    if (!rows || rows.length === 0) {
        return html`<p class="muted diff-empty">${truncated ? "This file's diff is past the cut of the patch." : "No text diff (a binary file or a mode change)."}</p>`;
    }

    return html`<div class="diff-block" role="table" aria-label="Diff">
        ${rows.map((row, index) => html`<div class=${`diff-line ${row.kind}`} key=${index} role="row">
            <span class="diff-number" aria-hidden="true">${row.number}</span>
            <span class="diff-sign" aria-hidden="true">${row.kind === "add" ? "+" : row.kind === "del" ? "−" : ""}</span>
            <span class="diff-text">${row.text}</span>
        </div>`)}
    </div>`;
}


function FileCard({ file, view, sections, actions }) {

    const decision = file.decision || "pending";
    const open = view.open.has(file.path);
    const busy = view.busy.has(file.path);
    const conflict = view.conflicts.get(file.path);
    const finished = view.diff?.finished !== false;
    const name = file.path.split("/").pop();
    const canOpen = decision !== "rejected" ? file.status !== "D" : file.status !== "A";

    return html`<article class=${`change-card decision-${decision}`} key=${file.path} data-path=${file.path}>
        <header class="change-card-head">
            <span class=${`change-dot status-${file.status}`} title=${STATUS_WORD[file.status] || file.status} aria-hidden="true"></span>
            <span class="change-name">${name}</span>
            <span class="change-lang">${languageOf(file.path)}</span>
        </header>
        <div class="change-path">${file.path}</div>
        <div class="change-meta">
            <span class=${`decision-pill ${decision}`}>${decision}</span>
            <span class="change-status">${STATUS_WORD[file.status] || file.status}</span>
            <span class="change-counts"><span class="plus">+${file.added || 0}</span> <span class="minus">−${file.removed || 0}</span></span>
            <button
                type="button"
                class="link change-diff-toggle"
                aria-expanded=${open ? "true" : "false"}
                onClick=${() => actions.toggleDiff(file.path)}
            >${open ? "Hide diff" : "Show diff"}</button>
        </div>
        ${open ? html`<${DiffBlock} rows=${diffLines(patchFor(sections, file.path))} truncated=${Boolean(view.diff?.truncated)} />` : null}
        ${conflict ? html`<p class="change-conflict" role="alert">Changed again after the task. Rejecting it anyway overwrites those edits.</p>` : null}
        ${!view.readOnly ? html`<div class="change-actions">
            ${decision === "pending" ? html`<button type="button" class="ghost change-accept" disabled=${busy} onClick=${() => actions.accept([file.path])}>✓ Accept</button>` : null}
            ${decision === "accepted" ? html`<button type="button" class="ghost" disabled=${busy} onClick=${() => actions.undecide([file.path])}>Undo accept</button>` : null}
            ${decision !== "rejected" ? html`<button
                type="button"
                class="ghost danger change-reject"
                disabled=${busy || !finished}
                title=${finished ? "Put this file back as it was before the task" : "The task is still running"}
                onClick=${() => actions.reject([file.path], Boolean(conflict))}
            >${conflict ? "Reject anyway" : "✕ Reject"}</button>` : html`<span class="muted change-rejected-note">Put back as it was before the task.</span>`}
            ${canOpen ? html`<button type="button" class="link change-open" onClick=${() => actions.openFile(file.path)}>Open</button>` : null}
        </div>` : null}
    </article>`;
}


/* B3: an empty Changes view in a folder without git says so and offers
   the real action; the old button was dead because no repository existed */
function NoRepository({ view, actions }) {

    if (view.readOnly) return html`<section class="changes-empty-git" role="status">
        <h3>Not a Git repository</h3>
        <p class="muted">This project has no recorded Git snapshots to show.</p>
    </section>`;
    return html`<section class="changes-empty-git" role="status">
        <h3>Not a git repository</h3>
        <p class="muted">
            Every task in a git project gets a before and after snapshot
            (RUN_SNAPSHOTS), so its files can be reviewed and accepted or
            put back. The folder ${view.root ? html`<code>${view.root}</code>` : "of this project"} is not a
            git repository yet, so there is nothing to show.
        </p>
        <button
            type="button"
            class="ghost changes-git-init"
            disabled=${view.gitCreating}
            onClick=${() => actions.initGit()}
        >${view.gitCreating ? "Creating…" : "Create repository"}</button>
        ${view.error ? html`<p class="interrupted-error" role="alert">${view.error}</p>` : null}
    </section>`;
}


export function ChangesBody({ view, actions }) {

    if (view.loading && view.runs.length === 0) return html`<${SkeletonRows} count=${4} label="Loading task changes…" />`;
    if (view.error && view.runs.length === 0 && view.gitReady !== false) return html`<p class="interrupted-error">${view.error}</p>`;
    if (view.runs.length === 0 && view.gitReady === false) return html`<${NoRepository} view=${view} actions=${actions} />`;
    if (view.runs.length === 0) {
        const where = view.root ? ` in ${view.root}` : "";
        const off = view.enabled === false ? " RUN_SNAPSHOTS is off, so tasks are not being recorded." : "";
        return html`<p class="muted">No task has been recorded yet${where}. Each task in a git project gets a before and after snapshot (RUN_SNAPSHOTS).${off}</p>`;
    }

    const files = view.diff?.files || [];
    const totals = changeTotals(files);
    const sections = splitPatch(view.diff?.patch);
    const shown = files.filter(file => view.filter === "all" || (file.decision || "pending") === view.filter);
    const pending = files.filter(file => (file.decision || "pending") === "pending").map(file => file.path);
    const finished = view.diff?.finished !== false;

    return html`
        <${RunTabs} view=${view} actions=${actions} />
        ${view.notice ? html`<p class="notice" role="status">${view.notice}</p>` : null}
        ${view.error ? html`<p class="interrupted-error">${view.error}</p>` : null}
        ${view.diffLoading && !view.diff ? html`<${SkeletonLines} rows=${6} label="Loading the task's changes…" />` : null}
        ${view.diff ? html`
            <div class="changes-overview">
                <${Totals} totals=${totals} />
                ${files.length === 0 ? html`<p class="muted">This task changed no file.</p>` : html`
                    <div class="changes-toolbar">
                        <${Filters} view=${view} totals=${totals} actions=${actions} />
                        ${!view.readOnly ? html`<div class="changes-bulk">
                            <button type="button" class="ghost" disabled=${pending.length === 0 || view.busy.size > 0} onClick=${() => actions.accept(pending)}>Accept all pending</button>
                            <button type="button" class="ghost danger" disabled=${pending.length === 0 || view.busy.size > 0 || !finished} onClick=${() => actions.reject(pending, false)}>Reject all pending</button>
                        </div>` : null}
                    </div>`}
                ${!finished ? html`<p class="muted">${view.readOnly ? "The task is still running. This snapshot may be incomplete." : "The task is still running: its files can be read and accepted, and rejected once it has finished."}</p>` : null}
                ${view.diff.truncated ? html`<p class="muted">The patch was cut; the last files may show no diff.</p>` : null}
                <div class="change-cards">
                    ${shown.map(file => html`<${FileCard} key=${file.path} file=${file} view=${view} sections=${sections} actions=${actions} />`)}
                    ${files.length > 0 && shown.length === 0 ? html`<p class="muted">No ${view.filter} file.</p>` : null}
                </div>
            </div>` : null}
    `;
}
