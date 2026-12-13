/*
|--------------------------------------------------------------------------
| Composer
|--------------------------------------------------------------------------
|
| Task submission: the target projects, attachments and their upload, the
| reasoning effort, and sending the task (or queueing it per project).
*/

import { state, touch } from "./store.js";
import { el, failureText, notifyError, setStatus } from "./console-core.js";
import { projectById } from "./project-routing.js";
import { drainProjectTaskQueue, labelChatForProject, sendCorrection } from "./queue-controller.js";
import { apiFetch } from "./auth-transport.js";
import { clearStashedComposer, viewKey } from "./project-view-memory.js";
import { lastRunPayloadFor, rememberRunPayload, resumeTaskText } from "./run-payload.js";


/* one draft per project: what was typed in one is not offered in another */
const TASK_DRAFT_KEY = "structured-ai.taskDraft";
const draftKey = projectId => `${TASK_DRAFT_KEY}:${viewKey(projectId)}`;


function draftStorage() {

    try {
        if (typeof globalThis !== "undefined" && globalThis.localStorage) {
            return globalThis.localStorage;
        }
    } catch {
        /* private mode */
    }

    return null;
}


export function readTaskDraft(projectId = state.currentProjectId) {

    const storage = draftStorage();
    if (!storage) return "";

    try {
        const own = storage.getItem(draftKey(projectId));
        if (own !== null) return own;

        /* the single draft of earlier versions goes to the first project that asks */
        const legacy = storage.getItem(TASK_DRAFT_KEY);
        if (legacy) {
            storage.removeItem(TASK_DRAFT_KEY);
            storage.setItem(draftKey(projectId), legacy);
        }
        return legacy || "";
    } catch {
        return "";
    }
}


export function writeTaskDraft(text, projectId = state.currentProjectId) {

    const storage = draftStorage();
    if (!storage) return;

    const value = String(text ?? "");

    try {
        if (value === "") storage.removeItem(draftKey(projectId));
        else storage.setItem(draftKey(projectId), value);
    } catch {
        /* storage quota or private mode */
    }
}


export function initTaskDraft() {

    const field = el("task");
    if (!field) return;

    const saved = readTaskDraft();
    if (saved !== "" && field.value === "") {
        field.value = saved;
    }

    /* the run button follows the box: Run needs text, a busy run queues it */
    field.addEventListener("input", () => {
        writeTaskDraft(field.value);
        touch("composer");
    });
    touch("composer");
}


function selectedTaskScope() {

    return state.taskScopeMode || "current";
}


export function selectedTaskProjectIds() {

    if (selectedTaskScope() === "multiple") {
        return [...state.taskProjectIds];
    }

    return state.currentProjectId ? [state.currentProjectId] : [];
}


export function renderAttachments() {

    touch("attachments");
}


export function removeAttachment(index) {

    state.attachments.splice(index, 1);
    state.attachmentError = null;
    touch("attachments");
}


async function uploadAttachmentsForProject(projectId, attachments = state.attachments) {

    const key = projectId || "__default__";
    const pending = attachments.filter(attachment => !attachment.uploaded.has(key));

    if (pending.length > 0) {
        const form = new FormData();
        for (const attachment of pending) {
            form.append("files", attachment.file, attachment.file.name);
        }

        const query = projectId ? `?projectId=${encodeURIComponent(projectId)}` : "";
        const response = await apiFetch(`/api/uploads${query}`, {
            method: "POST",
            body: form
        });
        const payload = await response.json().catch(() => ({}));

        if (!response.ok || !Array.isArray(payload.files) || payload.files.length !== pending.length) {
            throw new Error(payload.error || `File upload failed (${response.status}).`);
        }

        pending.forEach((attachment, index) => {
            attachment.uploaded.set(key, payload.files[index]);
        });
    }

    return attachments.map(attachment => attachment.uploaded.get(key));
}


export function taskWithAttachments(task, files) {

    if (!files || files.length === 0) return task;

    return `${task}\n\nAttached files (stored locally on the server):\n${files
        .map(file => `- ${JSON.stringify(file.name)}: ${JSON.stringify(file.path)}`)
        .join("\n")}\n\nTreat these as user-provided input files. Inspect or extract them as appropriate for the task; do not execute uploaded code unless the task explicitly requires it.`;
}


function setUploadingState(uploading) {

    state.uploading = Boolean(uploading);
    touch("composer");
}


function setSubmittingState(submitting) {

    state.submitting = Boolean(submitting);
    const locked = Boolean(state.uploading || state.submitting);
    const run = el("runButton");
    if (run && run.dataset.mode !== "stop") run.disabled = locked;
    touch("composer");
}


function startLabeledProjectQueue(task, projectIds, attachmentFilesByProject = new Map(), reasoningEffort = null, runFlags = {}) {

    state.multiQueueTotal = projectIds.length;
    state.multiQueueActive = true;
    state.multiQueue = projectIds.map(id => ({
        projectId: id,
        task: taskWithAttachments(
            `[${(projectById(id) || { name: id }).name}] ${task}`,
            attachmentFilesByProject.get(id) || []
        ),
        reasoningEffort,
        runFlags
    }));

    drainProjectTaskQueue();
}


/*
| Plan first / dollar cap of the next task (roadmap P3-03, P3-05),
| as the request fields the server reads. Empty fields send nothing.
*/
export function selectedRunFlags() {

    const flags = {};
    const cap = (el("taskMaxCost")?.value || "").trim();

    if (state.composerPlanMode) flags.plan_mode = true;
    if (cap !== "" && Number.isFinite(Number(cap)) && Number(cap) >= 0) flags.max_cost_usd = Number(cap);

    return flags;
}


export function selectedReasoningEffort() {

    const selected = el("taskEffort")?.value || "inherit";

    return ["low", "medium", "high", "xhigh"].includes(selected) ? selected : null;
}


export function clearComposer() {

    const task = el("task");

    if (task) task.value = "";
    writeTaskDraft("");
    touch("composer");

    /* plan mode belongs to one task; the dollar cap stays */
    if (state.composerPlanMode) {
        state.composerPlanMode = false;
        touch("header");
    }

    state.attachments = [];
    state.attachmentError = null;
    touch("attachments");
}


/*
| A sent message leaves the box at once, whatever happens next; only a
| send that failed puts the words back (when nothing new was typed), so
| they are not lost.
*/
function takeComposerText() {

    const field = el("task");
    const typed = field ? field.value : "";
    const origin = state.currentProjectId || null;

    if (field) field.value = "";
    writeTaskDraft("");
    touch("composer");

    /* the operator may have moved to another project meanwhile: the
       words go back to the draft of the project they were typed in */
    return function restore() {
        if (typed === "") return;
        if ((state.currentProjectId || null) !== origin) {
            if (readTaskDraft(origin) === "") writeTaskDraft(typed, origin);
            return;
        }
        if (field && field.value === "") {
            field.value = typed;
            writeTaskDraft(typed);
            touch("composer");
        }
    };
}


/* the send was accepted: the box is emptied where it was sent from */
function clearComposerOf(origin, submitted) {

    if ((state.currentProjectId || null) === origin) {
        if (state.attachments === submitted.attachments) {
            state.attachments = state.attachments.filter(item => !submitted.attachmentIds.has(item.id));
            if (!state.attachments.length) state.attachmentError = null;
            touch("attachments");
        }
        if (state.composerPlanMode === submitted.planMode && submitted.planMode) {
            state.composerPlanMode = false;
            touch("header");
        }
    } else {
        clearStashedComposer(origin, submitted);
    }
}

/* uploads the attachments for each target; false (and a chip error) on failure */
export async function uploadFor(projectIds, filesByProject, attachments = state.attachments) {

    if (attachments.length === 0) {
        return true;
    }

    setUploadingState(true);

    try {
        for (const projectId of projectIds) {
            filesByProject.set(projectId || "__default__", await uploadAttachmentsForProject(projectId, attachments));
        }
        return true;
    } catch (error) {
        state.attachmentError = error.message;
        touch("attachments");
        return false;
    } finally {
        setUploadingState(false);
    }
}


/* "Correct now": the text reaches the running turn before its next step */
export async function submitCorrection() {

    const field = el("task");
    const text = field ? field.value.trim() : "";

    if (text === "" || !state.currentProjectId || state.submitting || state.uploading) {
        return false;
    }

    setSubmittingState(true);
    const origin = state.currentProjectId || null;
    const restore = takeComposerText();
    const submitted = { attachments: state.attachments, attachmentIds: new Set(state.attachments.map(item => item.id)), planMode: state.composerPlanMode };

    try {
        if (await sendCorrection(text)) {
            clearComposerOf(origin, submitted);
            return true;
        }
        restore();
        return false;
    } finally {
        setSubmittingState(false);
    }
}


export async function submitTask(task, reasoningEffort, runFlags = selectedRunFlags(), originProjectId = undefined, { remember = true } = {}) {

    if (state.submitting || state.uploading || (originProjectId === undefined && state.multiQueueActive && selectedTaskProjectIds().length > 1)) {
        return false;
    }

    setSubmittingState(true);
    /* everything below belongs to the project the message was sent from,
       even when the operator switches to another one before the answer;
       a Retry pins the project the failed run was started from (UI-2.4) */
    const replay = originProjectId !== undefined;
    const origin = replay ? originProjectId : (state.currentProjectId || null);
    const originalAttachments = state.attachments;
    const attachments = replay ? [] : [...originalAttachments];
    const here = () => (state.currentProjectId || null) === origin;
    /* a Retry/Resume sends a stored payload: what the operator is typing
       in the box meanwhile is theirs and stays (review #10) */
    const restore = replay ? () => {} : takeComposerText();
    const submitted = { attachments: originalAttachments, attachmentIds: new Set(attachments.map(item => item.id)), planMode: state.composerPlanMode };
    const sent = () => { if (!replay) clearComposerOf(origin, submitted); };

    try {
        const goal = runFlags?.plan_mode && !runFlags.goal
            ? String(task || "").trim().slice(0, 2000)
            : "";
        const effectiveFlags = goal ? { ...runFlags, goal } : runFlags;

        const targets = originProjectId !== undefined ? [] : selectedTaskProjectIds();
        const projectIds = targets.length > 0 ? targets : [null];
        const files = new Map();

        if (!(await uploadFor(projectIds, files, attachments))) {
            restore();
            return false;
        }

        if (targets.length > 1) {
            startLabeledProjectQueue(task, targets, files, reasoningEffort, effectiveFlags);
            sent();
            return true;
        }

        const projectId = originProjectId !== undefined ? originProjectId : (targets[0] || null);

        if (attachments.length > 0) {
            task = taskWithAttachments(task, files.get(projectId || "__default__"));
        }

        /* a busy project queues the message for its next turn (P1-04) */
        const statusBefore = state.status;
        const busy = statusBefore === "running";

        const url =
            projectId
                ? `/api/projects/${encodeURIComponent(projectId)}/tasks`
                : "/api/tasks";

        let response;

        try {
            response = await apiFetch(url, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({
                    task,
                    ...(reasoningEffort ? { reasoning_effort: reasoningEffort } : {}),
                    ...effectiveFlags
                })
            });
        } catch (error) {
            restore();
            notifyError(`The task could not be sent: ${error.message || "network error"}`);
            return false;
        }

        if (!response.ok) {
            restore();
            notifyError(await failureText(response, "The task was not started"));
            return false;
        }

        const accepted = typeof response.json === "function" ? await response.json().catch(() => ({})) : {};

        /* UI-2.4: what this run was started with, per project, for Retry
           and Resume; only a run the server accepted (review #12) */
        if (remember) {
            rememberRunPayload({ task, reasoningEffort: reasoningEffort || null, runFlags: effectiveFlags || null, projectId });
        }

        sent();

        if (accepted && accepted.queued === true) {
            /* the queue panel shows it; the run on screen goes on */
            return true;
        }

        /* another project is on screen now: its own stream tells this one's
           status when the operator comes back */
        if (!here()) {
            return true;
        }

        state.activeProjectId = projectId;
        if (!busy && state.status === statusBefore) {
            setStatus("running");
        }

        if (projectId) {
            labelChatForProject(projectId);
        }

        return true;
    } finally {
        setSubmittingState(false);
    }
}


/* UI-2.4: the outcome card's Retry sends the same payload again, to the
   project on screen (the one whose run failed) */
export async function retryLastRun() {

    const last = lastRunPayloadFor();

    if (!last || state.submitting || state.uploading) {
        return false;
    }

    return submitTask(
        last.task,
        last.reasoningEffort || undefined,
        last.runFlags || selectedRunFlags(),
        last.projectId
    );
}


/* review #11: Resume continues the stopped turn's conversation (its history
   holds what was done) instead of starting the task over; the payload it
   continues stays the original one, so a second Stop/Resume does too */
export async function resumeLastRun() {

    const last = lastRunPayloadFor();

    if (!last || state.submitting || state.uploading) {
        return false;
    }

    return submitTask(
        resumeTaskText(last.task),
        last.reasoningEffort || undefined,
        last.runFlags || selectedRunFlags(),
        last.projectId,
        { remember: false }
    );
}
