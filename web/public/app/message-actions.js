/*
|--------------------------------------------------------------------------
| Editing and deleting a sent message
|--------------------------------------------------------------------------
|
| Under each message the operator sent: Edit and Delete. Both take the
| conversation back to just before that message (the server removes it
| and everything after it from the transcript and the model's history);
| an edit then sends the new words, so the answer is regenerated from
| there. Neither is offered while a task runs. Files the removed turns
| changed stay as they are, unless "Also restore the files" is ticked
| (P5-05, offered when those turns changed files): the server then puts
| them back from the runs' snapshots first.
*/

import { state } from "./store.js";
import { apiRequest, confirmDialog } from "./operator-api.js";
import { selectedReasoningEffort, selectedRunFlags } from "./composer-controller.js";
import { isRewindable, turnChanges } from "./conversation-model.js";
import { notify } from "../ui/notify.js";
import { openDialog } from "./dialog.js";


function rewindOrigin() {
    return { project: state.currentProjectId || null, navigation: state.projectNavigation, session: state.session?.id || null };
}

function sameOrigin(origin, message) {
    return origin.project === (state.currentProjectId || null) && origin.navigation === state.projectNavigation &&
        origin.session === (state.session?.id || null) && (state.messages || []).some(item => item.turn_id === message.turn_id);
}

async function rewind(origin, body, failureLabel) {
    const url = origin.project ? `/api/projects/${encodeURIComponent(origin.project)}/rewind` : "/api/rewind";
    const result = await apiRequest(url, { json: body });
    if (result.ok) return true;
    const { restored_runs: restored, restore_incomplete: incomplete } = result.payload || {};
    if (incomplete || (Array.isArray(restored) && restored.length)) {
        const runs = restored?.length ? ` Fully restored runs: ${restored.join(", ")}.` : " No run was confirmed fully restored.";
        notify(`File restore stopped and may have changed files. The conversation was not rewound.${runs} Review the files before trying again.`, { duration: 12000 });
    } else {
        notify(`${failureLabel}: ${result.error}`);
    }
    return false;
}

/* a message the operator sent: isRewindable lives with the conversation
   model so the first paint of the chat (chat-mount.js) needs no more */
export { isRewindable };


/* ... and only between tasks */
function canRewind(message) {

    return isRewindable(message) && state.status !== "running";
}


/* how many files the turns from this message on changed */
function changedFilesFrom(message) {

    const messages = state.messages || [];
    const at = messages.findIndex(item => isRewindable(item) && item.turn_id === message.turn_id);
    const changesOf = turnChanges(state.events);
    const turns = new Set(at === -1 ? [] : messages.slice(at).map(item => item && item.turn_id).filter(Boolean));

    return [...turns].reduce((sum, turnId) => sum + (changesOf(turnId)?.files || 0), 0);
}


/* the "Also restore the files" box, or null when nothing was changed */
function restoreOption(message) {

    const files = changedFilesFrom(message);

    if (!files) return null;

    const label = document.createElement("label");
    label.className = "message-restore-files";

    const box = document.createElement("input");
    box.type = "checkbox";
    box.name = "restoreFiles";

    label.append(box, ` Also restore the files these turns changed (${files})`);

    const wrapper = document.createElement("div");
    const note = document.createElement("p");
    note.textContent = "File restore is not atomic. If a restore fails, some files can already have changed.";
    wrapper.append(label, note);
    return { element: wrapper, checked: () => box.checked };
}


/* the edit box: new words, then the conversation is regenerated from here */
function editDialog(text, restore) {

    return new Promise(resolve => {

        let settled = false;
        const finish = value => {
            if (settled) return;
            settled = true;
            resolve(value);
        };

        const form = document.createElement("form");
        form.className = "message-edit-form";

        const field = document.createElement("textarea");
        field.className = "message-edit-input";
        field.rows = 6;
        field.value = text;
        field.setAttribute("aria-label", "Message");

        const note = document.createElement("p");
        note.className = "message-edit-note";
        note.textContent = restore
            ? "The answer and every later message are replaced by a new run from here."
            : "The answer and every later message are replaced by a new run from here. Files already changed stay as they are.";

        form.append(field, note);
        if (restore) form.append(restore.element);

        const submit = () => {
            const value = field.value.trim();
            if (value === "") {
                field.focus();
                return;
            }
            finish(value);
            handle.close("submit");
        };

        form.addEventListener("submit", event => {
            event.preventDefault();
            submit();
        });

        const handle = openDialog({
            title: "Edit message",
            size: "medium",
            className: "message-edit-modal",
            body: form,
            footer: Modal.row(
                Modal.button("Cancel", "ghost", () => {
                    finish(null);
                    handle.close("cancel");
                }),
                Modal.button("Send", "", submit)
            ),
            onClose: () => finish(null)
        });

        field.focus();
        field.setSelectionRange(field.value.length, field.value.length);
    });
}


export async function editMessage(message) {

    if (!canRewind(message)) return false;

    const origin = rewindOrigin();
    const restore = restoreOption(message);
    const text = await editDialog(String(message.content || ""), restore);

    if (text === null || !canRewind(message) || !sameOrigin(origin, message)) return false;

    const effort = selectedReasoningEffort();

    return rewind(origin, {
        turn_id: message.turn_id,
        text,
        ...(restore?.checked() ? { restore_files: true } : {}),
        ...(effort ? { reasoning_effort: effort } : {}),
        ...selectedRunFlags()
    }, "The message was not edited");
}


export async function deleteMessage(message) {

    if (!canRewind(message)) return false;

    const origin = rewindOrigin();
    const restore = restoreOption(message);
    const confirmed = await confirmDialog(
        restore
            ? "This message, its answer and every later message are removed from the conversation."
            : "This message, its answer and every later message are removed from the conversation. Files already changed stay as they are.",
        { title: "Delete message", confirmLabel: "Delete", confirmClass: "danger", extra: restore?.element || null }
    );

    if (!confirmed || !canRewind(message) || !sameOrigin(origin, message)) return false;

    return rewind(origin, { turn_id: message.turn_id, ...(restore?.checked() ? { restore_files: true } : {}) }, "The message was not deleted");
}
