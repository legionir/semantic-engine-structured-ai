/*
| Plan card: objective, phases with their steps, and the runtime routine.
|
| The phase being developed starts open: the one in progress by status,
| else the one holding the in-progress step, else the first phase that is
| not finished. Preact only writes `open` when that default changes, so a
| phase the operator folded or unfolded stays the way they left it while
| the plan keeps updating — until the active phase moves.
*/

import { html } from "./dom.js";


export function planSummary(plan) {

    if (!plan || !plan.exists) {
        return "";
    }

    return `${plan.done || 0}/${plan.steps || 0} done${plan.blocked ? ` · ${plan.blocked} blocked` : ""}${plan.stale ? " · stale" : ""}`;
}


function Step({ step }) {

    const status = step.status || "pending";

    return html`<li class=${`plan-step ${status}`}>
        <div class="plan-step-head">
            <span class="plan-step-id">${step.id}</span>
            <span class="plan-step-title">${step.title}</span>
            <span class=${`badge ${status}`}>${status}</span>
            ${step.agent ? html`<span class="plan-step-agent">${`@${step.agent}`}</span>` : null}
        </div>
        ${step.evidence ? html`<div class="plan-evidence">${step.evidence}</div>` : null}
    </li>`;
}


function Phase({ phase, index, open }) {

    const status = phase.status || "pending";
    const steps = phase.steps || [];

    return html`<details class="plan-phase" open=${open}>
        <summary>
            <span>${`${phase.id || `phase ${index + 1}`} · ${phase.title || "Untitled phase"}`}</span>
            <span class=${`badge ${status}`}>${status}</span>
        </summary>
        ${phase.goal ? html`<div class="plan-goal">${phase.goal}</div>` : null}
        <ol class="plan-steps">
            ${steps.map((step, position) => html`<${Step} key=${step.id || position} step=${step} />`)}
            ${steps.length === 0 ? html`<li class="empty">No steps defined.</li>` : null}
        </ol>
    </details>`;
}


export function Plan({ plan }) {

    if (!plan || !plan.exists) {
        return html`<p class="empty">${plan?.error ? `Plan unavailable: ${plan.error}` : "No plan yet."}</p>`;
    }

    const phases = plan.phases || [];

    /* the phase under development, else the first not yet finished */
    const activeIndex = phases.findIndex(phase =>
        phase.status === "in_progress"
        || (phase.steps || []).some(step => step.status === "in_progress")
    );
    const current = activeIndex !== -1
        ? activeIndex
        : Math.max(0, phases.findIndex(phase => !["done", "skipped"].includes(phase.status || "pending")));

    const stale = plan.stale && Array.isArray(plan.stale.files) ? plan.stale.files : null;

    return html`
        ${stale ? html`<p class="plan-stale" role="status">
            <span class="badge warn">stale</span>
            <span>${`Files written that no open step names: ${stale.join(", ")}. The agent was asked to update the plan.`}</span>
        </p>` : null}
        ${plan.objective ? html`<p class="plan-objective">${plan.objective}</p>` : null}
        ${phases.map((phase, index) => html`<${Phase}
            key=${phase.id || `phase-${index}`}
            phase=${phase}
            index=${index}
            open=${index === current}
        />`)}
        ${plan.routine?.enabled ? html`<div class="plan-routine">${
            `Runtime routine · before: ${(plan.routine.before_task || []).join(", ") || "none"} · after: ${
                (plan.routine.after_task || []).join(", ") || "none"}`
        }</div>` : null}
    `;
}
