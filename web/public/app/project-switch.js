/*
|--------------------------------------------------------------------------
| Leaving one project and entering another
|--------------------------------------------------------------------------
|
| The page's half of project-view-memory: the fields only the page holds
| (the typed message, the effort and cap fields, the conversation's
| scroll position) are read when the operator leaves a project and put
| back when they return. The typed message lives in localStorage per
| project, so it also survives a reload.
*/

import { state, touch } from "./store.js";
import { el } from "./console-core.js";
import { stickToBottom } from "./dom.js";
import { readTaskDraft } from "./composer-controller.js";
import { restoreView, stashView } from "./project-view-memory.js";


function chatScroll() {

    const chat = el("chat");

    if (!chat || !chat.scrollHeight) {
        return null;
    }

    return { top: chat.scrollTop, atBottom: stickToBottom.before(chat) };
}


export function leaveProject(projectId) {

    stashView(state, projectId, {
        effort: el("taskEffort")?.value || "",
        maxCost: el("taskMaxCost")?.value || "",
        scroll: chatScroll()
    });
}


export function enterProject(projectId) {

    const page = restoreView(state, projectId);

    const task = el("task");
    if (task) task.value = readTaskDraft(projectId);

    const effort = el("taskEffort");
    if (effort) effort.value = page.effort || "inherit";

    const cap = el("taskMaxCost");
    if (cap) cap.value = page.maxCost || "";

    touch("composer", "attachments", "queue", "discussion", "header");
}


/* after the project's snapshot is drawn: back to where the reader was */
export function restoreScroll() {

    const scroll = state.pendingScroll;
    state.pendingScroll = null;

    /* following the end is what a freshly drawn conversation does anyway */
    if (!scroll || scroll.atBottom) {
        return;
    }

    const chat = el("chat");

    if (chat) {
        chat.scrollTop = Math.min(scroll.top, chat.scrollHeight);
    }
}
