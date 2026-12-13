/*
|--------------------------------------------------------------------------
| Agent quality in the console (roadmap P3-03, P3-05, P3-08, P3-09)
|--------------------------------------------------------------------------
|
|   plan banner    a turn sent with "Plan first" ends with its plan; the
|                  banner above the chat approves it (the next turn runs
|                  without plan mode and executes the plan) or sends a
|                  revision (still in plan mode)
|   cost / goal    what the run on screen has cost (and its cap), and the
|                  goal verdict, next to the composer
|   Changes        changes-controller.js: what each task changed, file by
|                  file, accepted or rejected one at a time
|   Review         a structured review of the diff, the staged changes, a
|                  branch, a commit or a pull request; the selected
|                  findings become the next task
*/

import { state, touch } from "./store.js";
import { html, mount, mountInModal } from "./dom.js";
import { el } from "./console-core.js";
import { apiRequest } from "./operator-api.js";
import { submitTask } from "./composer-controller.js";
import { SkeletonCards } from "./skeleton-view.js";
import { openTaskChanges } from "./changes-controller.js";


const SEVERITY_ORDER = ["critical", "high", "medium", "low", "info"];

function quality() {

    if (!state.qualityView) {
        state.qualityView = {
            planBusy: false,
            revision: "",
            review: { target: "diff", ref: "", focus: "", loading: false, error: null, result: null, selected: new Set() }
        };
    }

    return state.qualityView;
}

const projectQuery = () =>
    state.currentProjectId ? `?projectId=${encodeURIComponent(state.currentProjectId)}` : "";

const projectBody = projectId => projectId ? { projectId } : {};
const origin = () => ({ id: state.currentProjectId || null, navigation: state.projectNavigation });
const stillHere = where => where.id === (state.currentProjectId || null) && where.navigation === state.projectNavigation;


/* ------------------------------------------------------------ plan banner */

function planVisible(view) {

    const ready = view.planReady;

    if (!ready) return false;

    return (ready.project_id || null) === (view.currentProjectId || null);
}


export function PlanApproval({ state: view, actions }) {

    if (!planVisible(view)) return null;

    const local = quality();
    const display = view.planReady;

    return html`
        <div class="plan-approval" role="status" aria-live="polite">
            <strong>The plan is ready for your approval</strong>
            <span class="muted">Nothing in the project has changed yet. Open Plan to read it.</span>
            <div class="plan-approval-actions">
                <button type="button" disabled=${local.planBusy} onClick=${() => actions.approve(display)}>Approve and run</button>
                <input
                    type="text"
                    placeholder="What should change in the plan?"
                    value=${local.revision}
                    disabled=${local.planBusy}
                    onInput=${event => { local.revision = event.target.value; }}
                    onKeyDown=${event => { if (event.key === "Enter") actions.revise(display); }}
                />
                <button type="button" class="ghost" disabled=${local.planBusy} onClick=${() => actions.revise(display)}>Revise</button>
                <button type="button" class="ghost" disabled=${local.planBusy} onClick=${() => actions.dismiss()}>Dismiss</button>
            </div>
        </div>
    `;
}


export const planActions = {

    async approve(expected = state.planReady) {

        if (!planVisible(state) || expected !== state.planReady) return;
        const displayed = state.planReady;
        const project = origin();
        const local = quality();

        local.planBusy = true;
        touch("quality");

        /* no plan_mode: this turn may change the project */
        const ok = await submitTask("The plan is approved. Execute it now, step by step, and report what you changed.", null, {}, project.id);

        local.planBusy = false;
        if (ok && stillHere(project) && state.planReady === displayed) {
            state.planReady = null;
        }
        touch("quality");
    },

    async revise(expected = state.planReady) {

        if (!planVisible(state) || expected !== state.planReady) return;
        const displayed = state.planReady;
        const project = origin();
        const local = quality();
        const text = local.revision.trim();

        if (text === "") return;

        local.planBusy = true;
        touch("quality");

        const ok = await submitTask(`Revise the plan: ${text}`, null, { plan_mode: true }, project.id);

        local.planBusy = false;
        if (ok && stillHere(project) && state.planReady === displayed) {
            local.revision = "";
            state.planReady = null;
        }
        touch("quality");
    },

    dismiss() {

        state.planReady = null;
        touch("quality");
    }
};


/* ------------------------------------------------------- goal / cost cap */

/* the goal verdict, and a note when the dollar cap stopped the run */
export function RunStatusNote({ state: view }) {

    const goal = view.runGoal;
    const cap = view.costCap;
    const usage = view.contextUsage;
    const degraded = view.endpointDegraded;
    const percent = usage ? Math.min(100, Math.round((usage.tokens / usage.window) * 100)) : 0;

    if (!goal && !cap && !usage && !degraded) return null;

    return html`
        ${usage ? html`<span class=${`run-context${percent >= 80 ? " full" : ""}`} title=${`The last request used ${usage.tokens.toLocaleString()} of ${usage.window.toLocaleString()} tokens; older steps are compacted as it fills`}>context ${percent}%</span>` : null}
        ${degraded ? html`<span class="run-degraded" title=${degraded.reason}>${degraded.dropped === "response_format" ? `${degraded.model}: response schema off` : `${degraded.model}: degraded`}</span>` : null}
        ${cap ? html`<span class="run-cap-reached">${cap.max_tokens ? `stopped at the ${cap.max_tokens}-token budget` : `stopped at the $${cap.max_cost_usd} cost cap`}</span>` : null}
        ${goal ? html`
            <span class=${`run-goal ${goal.met ? "met" : "open"}`} title=${goal.reason || ""}>
                goal: ${goal.met ? "met" : goal.outcome === "stopped" ? "not met" : "not yet"}
            </span>` : null}
    `;
}


/* ----------------------------------------------------------------- Review */

function fixTaskFor(findings, label) {

    return [
        `Fix these findings from ${label}. For each one, check it is real first; fix it with the smallest correct change, and say which ones you did not fix and why.`,
        "",
        ...findings.map((item, index) =>
            `${index + 1}. [${item.severity}] ${item.file}${item.line ? `:${item.line}` : ""} — ${item.title}${item.detail ? `\n   ${item.detail}` : ""}${item.suggestion ? `\n   Suggested fix: ${item.suggestion}` : ""}`)
    ].join("\n");
}


function ReviewBody({ actions }) {

    const view = quality().review;
    const result = view.result && stillHere(view.result.origin) ? view.result : null;
    const needsRef = view.target === "commit" || view.target === "branch" || view.target === "pr";

    return html`
        <form class="review-form" onSubmit=${event => { event.preventDefault(); actions.run(); }}>
            <select value=${view.target} onChange=${event => { view.target = event.target.value; touch("review"); }}>
                <option value="diff">Uncommitted changes</option>
                <option value="staged">Staged changes</option>
                <option value="branch">Branch vs base</option>
                <option value="commit">One commit</option>
                <option value="pr">Pull request</option>
            </select>
            ${needsRef ? html`
                <input type="text" value=${view.ref}
                    placeholder=${view.target === "pr" ? "PR number" : view.target === "branch" ? "branch (default: current)" : "commit (default: HEAD)"}
                    onInput=${event => { view.ref = event.target.value; }} />` : null}
            <input type="text" value=${view.focus} placeholder="Focus (optional), e.g. security"
                onInput=${event => { view.focus = event.target.value; }} />
            <button type="submit" disabled=${view.loading}>${view.loading ? "Reviewing…" : "Review"}</button>
        </form>
        ${view.loading ? html`<${SkeletonCards} count=${3} label="Running review…" />` : null}
        ${view.error ? html`<p class="interrupted-error">${view.error}</p>` : null}
        ${result ? html`
            <div class="review-result">
                <p><strong>${result.label}</strong>${result.truncated ? " (diff cut at REVIEW_MAX_DIFF_CHARS)" : ""} — ${result.summary}</p>
                ${result.findings.length === 0 ? html`<p class="muted">No findings.</p>` : null}
                <ul class="review-findings">
                    ${result.findings.map((item, index) => html`
                        <li key=${index} class=${`finding severity-${item.severity}`}>
                            <label>
                                <input type="checkbox" checked=${view.selected.has(index)} onChange=${() => actions.toggle(index)} />
                                <span class="badge">${item.severity}</span>
                                <code>${item.file}${item.line ? `:${item.line}` : ""}</code>
                                ${item.outside_diff ? html`<span class="muted"> (outside the diff)</span>` : null}
                                <span> ${item.title}</span>
                            </label>
                            ${item.detail ? html`<div class="muted">${item.detail}</div>` : null}
                            ${item.suggestion ? html`<div>Fix: ${item.suggestion}</div>` : null}
                        </li>
                    `)}
                </ul>
                ${result.findings.length > 0 ? html`
                    <button type="button" disabled=${view.selected.size === 0} onClick=${() => actions.fix()}>
                        Fix selected (${view.selected.size})
                    </button>` : null}
            </div>` : null}
    `;
}


const reviewActions = {

    async run() {

        const view = quality().review;
        const ref = view.ref.trim();
        const project = origin();
        const request = Symbol("review");
        view.request = request;

        view.loading = true;
        view.error = null;
        view.result = null;
        touch("review");

        const result = await apiRequest("/api/review", {
            json: {
                ...projectBody(project.id),
                target: view.target,
                ...(view.target === "pr" ? { number: Number(ref) } : ref ? { ref } : {}),
                ...(view.focus.trim() ? { focus: view.focus.trim() } : {})
            }
        });

        if (view.request !== request) return;
        view.loading = false;
        if (!stillHere(project)) { touch("review"); return; }

        if (result.ok) {
            const findings = [...(result.payload.findings || [])]
                .sort((a, b) => SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity));
            view.result = { ...result.payload, findings, origin: project };
            view.selected = new Set(findings.map((item, index) => index).filter(index => ["critical", "high"].includes(findings[index].severity)));
        } else {
            view.error = result.error;
        }

        touch("review");
    },

    toggle(index) {

        const view = quality().review;

        if (view.selected.has(index)) view.selected.delete(index);
        else view.selected.add(index);

        touch("review");
    },

    async fix() {

        const view = quality().review;
        const reviewed = view.result;
        const handle = reviewHandle;
        if (!reviewed || !stillHere(reviewed.origin)) return;
        const findings = reviewed.findings.filter((item, index) => view.selected.has(index));

        if (findings.length === 0) return;

        const ok = await submitTask(fixTaskFor(findings, reviewed.label), null, {}, reviewed.origin.id);
        if (ok && reviewHandle === handle && view.result === reviewed) {
            handle?.close?.();
        }
    }
};


let reviewHandle = null;

export function openReview() {

    if (reviewHandle?.isOpen()) return reviewHandle;
    let dispose = () => {};

    reviewHandle = Modal.open({
        title: "Review",
        subtitle: "A structured review by a separate reviewer prompt",
        size: "large",
        onClose: () => {
            dispose();
            const view = quality().review;
            view.request = null;
            view.result = null;
            view.loading = false;
            reviewHandle = null;
        }
    });

    dispose = mountInModal(reviewHandle, () => ReviewBody({ actions: reviewActions }), ["review", "projects"], {}, "quality-modal");

    return reviewHandle;
}


/* ------------------------------------------------------------------- init */

export function initQuality() {

    const banner = el("planApproval");
    const note = el("runNote");

    if (banner) mount(banner, () => PlanApproval({ state, actions: planActions }), ["quality", "projects"]);
    if (note) mount(note, () => RunStatusNote({ state }), ["quality"]);

    el("taskChangesButton")?.addEventListener("click", () => openTaskChanges());
    el("reviewButton")?.addEventListener("click", openReview);
}
