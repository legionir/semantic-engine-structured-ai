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
|--------------------------------------------------------------------------
*/

import { html } from "./dom.js";
import { state } from "./store.js";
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


export function OutcomeView() {

    const outcome = outcomeOf(state.status, state.lastRunError);

    if (!outcome) return null;

    const hasPayload = Boolean(lastRunPayloadFor());
    const act = actionFor(outcome);
    const sandbox = sandboxSentence(state.gatewayHealth);

    return html`<section
        class=${`run-outcome tone-${outcome.tone}`}
        role="status"
        data-testid="run-outcome"
        key="run-outcome"
    >
        <div class="run-outcome-head">
            <span class="run-outcome-icon" aria-hidden="true">${outcome.icon}</span>
            <span class="run-outcome-label">${outcome.label}</span>
            ${state.lastRunError && state.lastRunError.message
                ? html`<${Detail} message=${state.lastRunError.message} />`
                : null}
        </div>
        <p class="run-outcome-text">
            ${state.lastRunError && state.lastRunError.message && !state.lastRunError.cancelled
                ? `${outcome.explanation} — ${state.lastRunError.message}`
                : outcome.explanation}
        </p>
        ${sandbox ? html`<p class="run-outcome-sandbox">${sandbox}</p>` : null}
        ${hasPayload && act ? html`<button
            type="button"
            class=${`ghost run-outcome-action action-${outcome.kind}`}
            onClick=${() => void act()}
        >${outcome.action}</button>` : null}
    </section>`;
}
