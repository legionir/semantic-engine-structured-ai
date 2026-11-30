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
| changed stay as they are; Changes reverts a run's files.
*/

import { state } from "./store.js";
import { failureText, notifyError } from "./console-core.js";
import { apiFetch } from "./auth-transport.js";
import { followDirection } from "./direction.js";
import { confirmDialog } from "./operator-api.js";
import { selectedReasoningEffort, selectedRunFlags } from "./composer-controller.js";


function rewindUrl() {

    const projectId = state.currentProjectId;

    return projectId ? `/api/projects/${encodeURIComponent(projectId)}/rewind` : "/api/rewind";
}


async function rewind(body, failureLabel) {

    try {

        const response = await apiFetch(rewindUrl(), {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body)
        });

        if (!response.ok) {
            notifyError(await failureText(response, failureLabel));
            return false;
        }

        return true;

    } catch (error) {

        notifyError(`${failureLabel}: ${error.message || "network error"}`);
        return false;
    }
}


/* a message the operator sent (not a correction to a running turn) */
export function isRewindable(message) {

    return Boolean(
        message &&
        message.role === "user" &&
        message.turn_id &&
        (message.kind || "message") !== "correction"
    );
}


/* ... and only between tasks */
function canRewind(message) {

    return isRewindable(message) && state.status !== "running";
}


/* the edit box: new words, then the conversation is regenerated from here */
function editDialog(text) {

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
        followDirection(field);

        const note = document.createElement("p");
        note.className = "message-edit-note";
        note.textContent = "The answer and every later message are replaced by a new run from here. Files already changed stay as they are.";

        form.append(field, note);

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

        const handle = Modal.open({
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

    const text = await editDialog(String(message.content || ""));

    if (text === null || !canRewind(message)) return false;

    const effort = selectedReasoningEffort();

    return rewind({
        turn_id: message.turn_id,
        text,
        ...(effort ? { reasoning_effort: effort } : {}),
        ...selectedRunFlags()
    }, "The message was not edited");
}


export async function deleteMessage(message) {

    if (!canRewind(message)) return false;

    const confirmed = await confirmDialog(
        "This message, its answer and every later message are removed from the conversation. Files already changed stay as they are.",
        { title: "Delete message", confirmLabel: "Delete", confirmClass: "danger" }
    );

    if (!confirmed || !canRewind(message)) return false;

    return rewind({ turn_id: message.turn_id }, "The message was not deleted");
}
