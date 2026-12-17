/*
|--------------------------------------------------------------------------
| Run outcome (UI-2.2, UI-2.3, UI-2.4)
|--------------------------------------------------------------------------
|
| The end of a run is one card, not two contradicting badges: the pill in
| the header and this card come from the same mapping, so a stopped run
| never reads as failed (U7). The card says in one sentence what happened,
| what the sandbox allows (U3, from /api/health), and offers the next step:
| Resume for a stopped run, Retry for a failed one (U4). Retry sends the
| same payload the failed run was started with; Resume continues the
| stopped turn's conversation from where it stopped (run-payload.js), it
| does not start the task over. Both act on the project on screen only.
|
| Pure: outcomeOf and sandboxSentence never touch the DOM, so they are
| tested in Node; the card is a small view over them.
|
| A failed run's message can be long (a provider error plus the plan's
| remaining steps). The body is capped to a few lines with "Show more",
| expanded it scrolls inside a bounded box, and the remaining steps show
| the first few with a count; the head and Retry never leave the screen.
| The × hides the card for that run only; the next run's end shows it.
|--------------------------------------------------------------------------
*/

import { html } from "./dom.js";
import { state, touch } from "./store.js";
import { resumeLastRun, retryLastRun } from "./composer-controller.js";
import { lastRunPayloadFor } from "./run-payload.js";


/* one mapping for the pill's word and the card's sentence */
export const OUTCOMES = Object.freeze({
    stopped: {
        kind: "stopped",
        tone: "warn",
        icon: "⏸",
        label: "Stopped",
        explanation: "The run was stopped before it finished. Everything it already did stays; Resume continues from there.",
        action: "Resume"
    },
    failed: {
        kind: "failed",
        tone: "bad",
        icon: "⚠",
        label: "Failed",
        explanation: "The run hit an error and ended early. Retry sends the same task again.",
        action: "Retry"
    },
    unsaved: {
        kind: "unsaved",
        tone: "bad",
        icon: "⚠",
        label: "Conversation not saved",
        explanation: "The run ended, but the conversation was not saved. Any actions it took may already have taken effect.",
        action: null
    },
    planned: {
        kind: "planned",
        tone: "ok",
        icon: "◷",
        label: "Planned",
        explanation: "The plan was saved. No implementation was started in this run.",
        action: null
    }
});


/* the run's end state, or null while it is idle, running or done */
export function outcomeOf(status, lastError = null) {

    if (status === "cancelled") return OUTCOMES.stopped;
    if (status === "planned") return OUTCOMES.planned;
    if (status !== "failed") return null;
    if (lastError?.code === "CONVERSATION_SAVE_FAILED") return OUTCOMES.unsaved;

    /* a stop the operator asked for can settle as failed on the wire */
    if (lastError && lastError.cancelled) return OUTCOMES.stopped;

    return OUTCOMES.failed;
}


/* U3: what /api/health's sandbox field means, in one sentence */
export function sandboxSentence(health) {

    const sandbox = health && health.sandbox;

    if (!sandbox || typeof sandbox !== "object") return null;

    if (sandbox.mode === "test") {
        return "The server is in test mode: commands run without isolation.";
    }

    if (sandbox.terminal === false) {
        return "No OS sandbox is configured, so terminal commands are disabled. Install bwrap (or Docker) and set PROCESS_SANDBOX_MODE to enable them.";
    }

    if (sandbox.isolated === true) {
        return `Commands run isolated from the system (${sandbox.mode}), so terminal tools work.`;
    }

    if (sandbox.terminal === true) {
        return "Terminal commands are enabled, without full isolation from the system.";
    }

    return null;
}


/* U4: the retry sends the payload the failed run was started with */
export async function retry() {

    return retryLastRun();
}


/* review #11: a stopped run is continued, not restarted */
export async function resume() {

    return resumeLastRun();
}


/* the card's button: what the outcome's action means */
export function actionFor(outcome) {

    if (!outcome) return null;
    if (outcome.kind === "stopped") return resume;
    if (outcome.kind === "failed") return retry;
    return null;
}


function Detail({ message }) {

    if (!message) return null;

    return html`<details class="run-outcome-detail">
        <summary>Error details</summary>
        <pre class="run-outcome-error">${message}</pre>
    </details>`;
}


/* how many remaining steps the collapsed card lists before the count */
export const STEP_PREVIEW = 3;


/*
| pure: a run message split into its lead text and the "Remaining steps:"
| list WindDown.js appends ("a; b; and 4 more."), so the card can show a
| few steps and a count instead of a wall of text
*/
export function splitRemainingSteps(message) {

    const text = typeof message === "string" ? message : "";
    const marker = text.indexOf("Remaining steps:");

    if (marker < 0) return { lead: text.trim(), steps: [], extra: 0 };

    const lead = text.slice(0, marker).trim();
    let rest = text.slice(marker + "Remaining steps:".length).trim();
    let extra = 0;

    const more = rest.match(/;?\s*and (\d+) more\.?\s*$/);

    if (more) {
        extra = Number(more[1]) || 0;
        rest = rest.slice(0, more.index);
    }

    rest = rest.replace(/\.\s*$/, "");

    const steps = rest.split(/;\s*/).map(step => step.trim()).filter(Boolean);

    return { lead, steps, extra };
}


/* the run this card is about: a dismiss hides it for that run only */
export function outcomeKey(outcome) {

    const error = state.lastRunError;

    return [outcome.kind, state.currentRunId || "", error && error.at || ""].join(":");
}


function dismiss(key) {

    state.runOutcomeDismissed = key;
    touch("run");
}


function toggle(key) {

    state.runOutcomeExpanded = state.runOutcomeExpanded === key ? null : key;
    touch("run");
}


function Steps({ steps, extra, expanded }) {

    if (steps.length === 0) return null;

    const shown = expanded ? steps : steps.slice(0, STEP_PREVIEW);
    const hidden = steps.length - shown.length + extra;

    return html`<div class="run-outcome-steps">
        <p class="run-outcome-steps-title">Remaining steps (${steps.length + extra})</p>
        <ul class="run-outcome-steps-list">
            ${shown.map((step, index) => html`<li key=${index}>${step}</li>`)}
        </ul>
        ${hidden > 0 ? html`<p class="run-outcome-steps-more">+${hidden} more</p>` : null}
    </div>`;
}


export function OutcomeView() {

    const outcome = outcomeOf(state.status, state.lastRunError);

    if (!outcome) return null;

    const key = outcomeKey(outcome);

    if (state.runOutcomeDismissed === key) return null;

    const hasPayload = Boolean(lastRunPayloadFor());
    const act = actionFor(outcome);
    const sandbox = sandboxSentence(state.gatewayHealth);
    const error = state.lastRunError;
    const message = error && error.message && !error.cancelled && outcome.kind !== "unsaved" ? error.message : "";
    const { lead, steps, extra } = splitRemainingSteps(message);
    const expanded = state.runOutcomeExpanded === key;
    const long = lead.length > 160 || steps.length > STEP_PREVIEW || extra > 0;

    return html`<section
        class=${`run-outcome tone-${outcome.tone}${expanded ? " is-expanded" : ""}`}
        role="status"
        data-testid="run-outcome"
        key="run-outcome"
    >
        <div class="run-outcome-head">
            <span class="run-outcome-icon" aria-hidden="true">${outcome.icon}</span>
            <span class="run-outcome-label">${outcome.label}</span>
            ${message
                ? html`<${Detail} message=${message} />`
                : null}
            <button
                type="button"
                class="ghost run-outcome-dismiss"
                aria-label=${`Dismiss the ${outcome.label.toLowerCase()} notice`}
                title="Hide this notice for this run"
                onClick=${() => dismiss(key)}
            >×</button>
        </div>
        <div class=${`run-outcome-body${long && !expanded ? " is-clamped" : ""}`} data-testid="run-outcome-body">
            <p class="run-outcome-text">
                ${lead ? `${outcome.explanation} — ${lead}` : outcome.explanation}
            </p>
            <${Steps} steps=${steps} extra=${extra} expanded=${expanded} />
        </div>
        ${sandbox ? html`<p class="run-outcome-sandbox">${sandbox}</p>` : null}
        <div class="run-outcome-actions">
            ${hasPayload && act ? html`<button
                type="button"
                class=${`ghost run-outcome-action action-${outcome.kind}`}
                onClick=${() => void act()}
            >${outcome.action}</button>` : null}
            ${long ? html`<button
                type="button"
                class="ghost run-outcome-more"
                aria-expanded=${expanded ? "true" : "false"}
                onClick=${() => toggle(key)}
            >${expanded ? "Show less" : "Show more"}</button>` : null}
        </div>
    </section>`;
}
