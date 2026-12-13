/*
|--------------------------------------------------------------------------
| Multi-project queue
|--------------------------------------------------------------------------
|
| A task sent to several projects runs once per project, one after another.
| The second half of the file asks the server to change one project's
| message queue (roadmap P1-04).
*/

import { state, touch } from "./store.js";
import { failureText, notifyError, pushMessage } from "./console-core.js";
import { projectById } from "./project-routing.js";
import { apiFetch } from "./auth-transport.js";
import { notify } from "../ui/notify.js";


export function labelChatForProject(projectId) {

    const project = projectById(projectId);
    const name = project ? project.name : projectId;

    pushMessage({
        role: "system",
        kind: "message",
        content: `Project · ${name}`,
        at: Date.now()
    });
}


/* The sequence follows admitted server jobs, never the visible stream. */
let queueCurrent = null;

function finishQueueItem(item) {
    if (queueCurrent !== item) return;
    clearTimeout(item.timer);
    queueCurrent = null;
    void drainProjectTaskQueue();
}

export function stopProjectQueue() {
    clearTimeout(queueCurrent?.timer);
    state.multiQueue = [];
    state.multiQueueTotal = 0;
    state.multiQueueActive = false;
    queueCurrent = null;
    touch("run");
}

function watchProjectRun(item) {
    const path = `/api/projects/${encodeURIComponent(item.projectId)}/jobs/${encodeURIComponent(item.jobId)}`;
    const poll = async () => {
        if (queueCurrent !== item) return;
        let detail;
        try {
            const response = await apiFetch(path);
            if (response.ok) detail = await response.json();
        } catch {
            /* Eventual recovery may make the same job visible again. */
        }
        if (queueCurrent !== item) return;
        const valid = detail?.job_id === item.jobId && detail.project_id === item.projectId;
        if (valid && ["done", "failed", "cancelled"].includes(detail.status)) {
            if (detail.status !== "done") notify(`Project ${item.projectId}: the submitted job ${detail.status}.`);
            finishQueueItem(item);
            return;
        }
        if ((!valid || !["queued", "running"].includes(detail.status)) && !item.warned) {
            item.warned = true;
            notify(`Project ${item.projectId}: the submitted job could not be verified. The remaining sequence is waiting.`);
        }
        item.timer = setTimeout(poll, state.queuePollMs);
    };
    void poll();
}


export async function drainProjectTaskQueue() {

    if (queueCurrent) {
        return;
    }

    if (state.multiQueue.length === 0) {
        state.multiQueueTotal = 0;
        state.multiQueueActive = false;
        touch("run");
        return;
    }

    const next = state.multiQueue.shift();

    queueCurrent = next;
    state.multiQueueActive = true;
    if (!state.currentProjectId || state.currentProjectId === next.projectId) labelChatForProject(next.projectId);
    touch("run");

    let failure = null;
    let accepted = null;

    try {

        const response =
            await apiFetch(
                `/api/projects/${encodeURIComponent(next.projectId)}/tasks`,
                {
                    method: "POST",
                    headers: { "content-type": "application/json" },
                    body: JSON.stringify({
                        task: next.task,
                        ...(next.reasoningEffort ? { reasoning_effort: next.reasoningEffort } : {}),
                        ...(next.runFlags || {})
                    })
                }
            );

        if (!response.ok) {
            failure = await failureText(response, `Could not start ${next.projectId}`);
        } else {
            accepted = await response.json().catch(() => null);
        }

    } catch (error) {
        if (queueCurrent === next) notify(`Project ${next.projectId}: admission could not be confirmed. The sequence is paused; check the project before restarting it. ${error.message || "Network error."}`);
        return;
    }

    if (queueCurrent !== next) {
        return;
    }

    if (failure) {
        notifyError(failure);
        finishQueueItem(next);
        return;
    }

    if (typeof accepted?.job_id !== "string" || !accepted.job_id || accepted.project_id !== next.projectId) {
        notify(`Project ${next.projectId}: the server did not confirm a job ID. The remaining sequence is paused.`);
        return;
    }
    next.jobId = accepted.job_id;
    watchProjectRun(next);
}


/*
|--------------------------------------------------------------------------
| A project's message queue (roadmap P1-04)
|--------------------------------------------------------------------------
|
| A message sent while the project is busy waits for its next turn. The
| queue panel edits, deletes, clears and resumes it; every change comes
| back on the stream as queue:changed, so these actions only ask.
*/

async function queueRequest(path, method, body, failureLabel, projectId = state.currentProjectId) {

    /* the console's own conversation (no project) has the same queue */
    const base = projectId ? `/api/projects/${encodeURIComponent(projectId)}` : "/api";

    try {

        const response = await apiFetch(`${base}${path}`, {
            method,
            headers: body ? { "content-type": "application/json" } : {},
            ...(body ? { body: JSON.stringify(body) } : {})
        });

        if (!response.ok) {
            notify(await failureText(response, failureLabel));
            return null;
        }

        return await response.json().catch(() => ({}));

    } catch (error) {

        notify(`${failureLabel}: ${error.message || "network error"}`, method === "DELETE" ? { retry: () => queueRequest(path, method, body, failureLabel, projectId) } : {});
        return null;
    }
}


export const messageQueueActions = Object.freeze({

    edit(itemId) {
        state.editingQueueItem = itemId;
        touch("queue");
    },

    async save(itemId, text) {

        const value = String(text || "").trim();

        if (value === "") {
            notify("A queued message cannot be empty; delete it instead.");
            return;
        }

        const projectId = state.currentProjectId;
        const navigation = state.projectNavigation;
        if (await queueRequest(`/queue/${encodeURIComponent(itemId)}`, "PATCH", { text: value }, "The queued message was not saved", projectId) &&
            state.currentProjectId === projectId && state.projectNavigation === navigation && state.editingQueueItem === itemId) {
            state.editingQueueItem = null;
            touch("queue");
        }
    },

    remove(itemId) {
        return queueRequest(`/queue/${encodeURIComponent(itemId)}`, "DELETE", null, "The queued message was not deleted");
    },

    clear() {
        return queueRequest("/queue", "DELETE", null, "The queue was not cleared");
    },

    resume() {
        return queueRequest("/queue/resume", "POST", null, "The queue was not resumed");
    }
});


/* a message for the running turn: read before the model's next step */
export async function sendCorrection(text) {

    if (!state.currentProjectId) {
        return null;
    }

    return queueRequest("/correction", "POST", { text }, "The correction was not sent");
}
