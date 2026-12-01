/*
|--------------------------------------------------------------------------
| Conversation tabs (roadmap P1-03)
|--------------------------------------------------------------------------
|
| A switcher in the conversation's header lists every live conversation:
| every project with something to show and the default workspace when it
| has one. Each tab carries its state (running,
| awaiting approval, done, failed, stopped), the number of messages waiting
| in its queue, and a marker when it changed while it was not on screen.
| Choosing one switches the console to that project's own stream, whose
| snapshot replays the whole conversation, so nothing is lost on a switch.
*/

import { html } from "./dom.js";
import { directionOf } from "./direction.js";


const BADGE_TEXT = Object.freeze({
    running: "running",
    awaiting: "awaiting approval",
    done: "done",
    failed: "failed",
    cancelled: "stopped",
    waiting: "waiting for a slot"
});


export function conversationKey(projectId) {

    return projectId || "__default__";
}


/* what a conversation is doing, approvals first: they block the run */
export function badgeOf(item) {

    if (item.pending_approvals > 0) {
        return "awaiting";
    }

    /* P1-07: started, but over the server-wide limit of concurrent runs */
    if (item.waiting_for_slot) {
        return "waiting";
    }

    return item.status || "idle";
}


export function conversationName(state, projectId) {

    if (!projectId) {
        return "Default Workspace";
    }

    const project = (state.projects || []).find(entry => entry.id === projectId);

    return project && project.name ? project.name : projectId;
}


/* the conversations worth a tab: the visible one and any with something to show */
export function visibleTabs(state) {

    const current = state.currentProjectId || null;
    const list = state.conversations || [];

    /* the conversation on screen always has its tab, even while empty */
    const all = list.some(item => item.project_id === current)
        ? list
        : [...list, { project_id: current, status: "idle", pending_approvals: 0, queue_length: 0, messages: 0 }];

    return all.filter(item =>
        item.project_id === current ||
        item.status === "running" ||
        item.pending_approvals > 0 ||
        item.queue_length > 0 ||
        item.messages > 0 ||
        state.attention.has(conversationKey(item.project_id))
    );
}


/* one conversation: its state dot, name, state and queue */
function ConversationLabel({ state, item, badge }) {

    return html`
        <span class="tab-dot" aria-hidden="true"></span>
        <span class="tab-name" dir=${directionOf(conversationName(state, item.project_id))}>${conversationName(state, item.project_id)}</span>
        ${BADGE_TEXT[badge] ? html`<span class="tab-badge">${BADGE_TEXT[badge]}</span>` : null}
        ${item.queue_length > 0
            ? html`<span class="tab-queue" title="messages waiting for the next turn">+${item.queue_length}</span>`
            : null}
    `;
}


/*
| A switcher in the conversation's header: an icon button naming the one
| on screen and how many are live; it opens a list of them. A single
| conversation needs no switcher.
*/
export function ConversationTabs({ state, onSelect, onToggle }) {

    const tabs = visibleTabs(state);

    if (tabs.length < 2) {
        return null;
    }

    const current = state.currentProjectId || null;
    const open = Boolean(state.conversationMenuOpen);
    const shown = tabs.find(item => item.project_id === current) || tabs[0];
    const shownBadge = badgeOf(shown);
    /* something elsewhere wants the operator */
    const elsewhere = tabs.some(item => item.project_id !== current &&
        (state.attention.has(conversationKey(item.project_id)) || badgeOf(item) === "awaiting"));

    return html`<div class=${`conversation-switch${open ? " open" : ""}`}>
        <button
            type="button"
            class=${`conversation-switch-trigger ${shownBadge}${elsewhere ? " attention" : ""}`}
            aria-haspopup="listbox"
            aria-expanded=${open ? "true" : "false"}
            aria-label=${`Switch conversation: ${conversationName(state, current)}, ${tabs.length} active${elsewhere ? ", one needs you" : ""}`}
            title="Switch conversation"
            onClick=${() => onToggle(!open)}
        >
            <span class="conversation-switch-icon" aria-hidden="true"></span>
            <span class="tab-dot" aria-hidden="true"></span>
            <span class="tab-name" dir=${directionOf(conversationName(state, current))}>${conversationName(state, current)}</span>
            <span class="conversation-switch-count" aria-hidden="true">${tabs.length}</span>
            <span class="conversation-switch-caret" aria-hidden="true"></span>
        </button>
        ${open ? html`<div class="conversation-menu" role="listbox" aria-label="Conversations">
            ${tabs.map(item => {

                const key = conversationKey(item.project_id);
                const active = item.project_id === current;
                const badge = badgeOf(item);
                const marked = state.attention.has(key);

                return html`<button
                    type="button"
                    role="option"
                    key=${key}
                    class=${`conversation-tab ${badge}${active ? " active" : ""}${marked ? " attention" : ""}`}
                    aria-selected=${active ? "true" : "false"}
                    data-project=${item.project_id || ""}
                    title=${item.task || conversationName(state, item.project_id)}
                    onClick=${() => onSelect(item.project_id)}
                >
                    <${ConversationLabel} state=${state} item=${item} badge=${badge} />
                </button>`;
            })}
        </div>` : null}
    </div>`;
}
