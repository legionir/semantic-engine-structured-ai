/*
|--------------------------------------------------------------------------
| What each project's last run was started with (UI-2.4, review #11/#12)
|--------------------------------------------------------------------------
|
| The outcome card's Retry and Resume act on the run the operator is
| looking at, so the payload is kept per project (viewKey: the default
| workspace has its own slot) and only once the server accepted the run:
| after a project switch the card can never offer another project's task,
| and a POST that was refused leaves the previous, real run in place.
|
| Resume is not a restart: the conversation's history already holds what
| the stopped turn did (its tool calls and their results; the turn extends
| it in place), so Resume starts the next turn of that same conversation
| with a message that says it was stopped and to carry on, the way the
| server continues an interrupted one (agent/persistence/SessionResume.js).
|--------------------------------------------------------------------------
*/

import { state } from "./store.js";
import { viewKey } from "./project-view-memory.js";


function payloads() {

    if (!state.lastRunPayloads || typeof state.lastRunPayloads !== "object") {
        state.lastRunPayloads = {};
    }

    return state.lastRunPayloads;
}


export function rememberRunPayload(payload) {

    payloads()[viewKey(payload.projectId || null)] = payload;
}


export function lastRunPayloadFor(projectId = state.currentProjectId) {

    return payloads()[viewKey(projectId || null)] || null;
}


export function resumeTaskText(task) {

    const original = String(task || "").trim();

    return [
        "Your previous turn was stopped before it finished.",
        "Everything you did up to that point is in the conversation above, including the tool calls you made and their results.",
        "Work may be half-done: check the current state of the files (and of anything you started) before repeating a step, then continue from where you stopped and finish the task.",
        ...(original ? ["", `The task you were working on: ${original}`] : [])
    ].join("\n");
}
