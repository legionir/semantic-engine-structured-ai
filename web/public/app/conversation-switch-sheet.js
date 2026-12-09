/*
|--------------------------------------------------------------------------
| Console conversation switcher on a phone (F1-5 / C3-9)
|--------------------------------------------------------------------------
|
| On a narrow screen the switcher's drop-down list gives way to the same
| conversation sheet Home uses (ui/conversation-sheet.js): the live
| conversations grouped by what they need, a search over them, and the
| one on screen checked. A wide screen keeps the drop-down.
|--------------------------------------------------------------------------
*/

import { openConversationList } from "../ui/conversation-sheet.js";
import { BADGE_TEXT, badgeOf, conversationKey, conversationName, visibleTabs } from "./conversation-tabs-view.js";


export const SWITCH_GROUPS = Object.freeze(["NEEDS YOU", "RUNNING", "OTHER"]);


export function useSwitchSheet() {

    return typeof matchMedia === "function" && matchMedia("(max-width: 639.98px)").matches;
}


function groupFor(state, item, badge) {

    if (badge === "awaiting" || state.attention.has(conversationKey(item.project_id))) return "NEEDS YOU";
    if (badge === "running" || badge === "waiting") return "RUNNING";

    return "OTHER";
}


export function switchRows(state) {

    return visibleTabs(state).map(item => {

        const badge = badgeOf(item);
        const parts = [BADGE_TEXT[badge] || "idle"];

        if (item.queue_length > 0) parts.push(`+${item.queue_length} queued`);
        if (item.task) parts.push(String(item.task).slice(0, 80));

        return {
            id: item.project_id || null,
            title: conversationName(state, item.project_id),
            subtitle: parts.join(" · "),
            glyph: "chat",
            group: groupFor(state, item, badge),
            className: `conversation-sheet-row ${badge}`
        };
    });
}


export function openSwitchSheet({ state, onSelect, trigger }) {

    return openConversationList({
        title: "Conversations",
        rows: switchRows(state),
        groups: SWITCH_GROUPS,
        current: state.currentProjectId || null,
        searchLabel: "Search conversations",
        emptyText: "No conversations match.",
        onPick: entry => onSelect(entry.id),
        trigger
    });
}
