/*
|--------------------------------------------------------------------------
| Home chat: conversation sheet (UI-1.3, mockup: dark-sheet)
|--------------------------------------------------------------------------
|
| The conversation <select> was unreadable on a phone; this sheet lists
| the chats as rows with the last message as a preview, grouped into
| PINNED, TODAY, YESTERDAY, PREVIOUS 7 DAYS and OLDER (by the local
| calendar day each was last touched), with a search over all of them,
| a new-chat button, and Back to close. Swipe a row left to delete it
| (with Undo); long-press it to rename it. A row acts only after the sheet
| has closed and popped its history entry, so what it opens next is not
| undone by the sheet's late popstate.
|--------------------------------------------------------------------------
*/

import { createSheet } from "../ui/sheet.js";
import { icon } from "../ui/icon.js";
import { openConversationList } from "../ui/conversation-sheet.js";
import { when } from "./chat-view.js";


export const GROUPS = Object.freeze(["PINNED", "TODAY", "YESTERDAY", "PREVIOUS 7 DAYS", "OLDER"]);


/* by local calendar day, so a chat from 23:50 yesterday is YESTERDAY at 00:10 */
export function groupOf(chat, now = new Date()) {

    if (chat.pinned === true) return "PINNED";

    const at = new Date(chat.updated_at);

    if (Number.isNaN(at.getTime())) return "OLDER";

    const dayStart = offset => new Date(now.getFullYear(), now.getMonth(), now.getDate() - offset).getTime();
    const touched = at.getTime();

    if (touched >= dayStart(0)) return "TODAY";
    if (touched >= dayStart(1)) return "YESTERDAY";
    if (touched >= dayStart(7)) return "PREVIOUS 7 DAYS";

    return "OLDER";
}


/*
| The shared conversation sheet (ui/conversation-sheet.js) with Home's
| groups. `onDelete(id, { restore })` and `onRename(id, title)` turn on
| swipe-left delete with Undo and long-press rename.
*/
export function openConversationSheet({ chats, current, onPick, onNew, onDelete, onRename, trigger }) {

    /* newest first inside each group */
    const newest = [...chats].sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));
    const rows = newest.map(chat => ({
        id: chat.id,
        title: chat.title,
        subtitle: chat.preview || "No messages yet",
        trailing: when(chat.updated_at),
        glyph: chat.pinned ? "pin" : "chat",
        group: groupOf(chat)
    }));

    return openConversationList({
        title: "Conversations",
        label: "Conversations",
        rows,
        groups: GROUPS,
        current,
        emptyText: "No chats match.",
        onPick: entry => onPick(entry.id),
        onNew,
        onDelete: onDelete ? (entry, handles) => onDelete(entry.id, handles) : null,
        onRename: onRename ? (entry, title) => onRename(entry.id, title) : null,
        trigger
    });
}


/* `acted`: a second tap while the menu is closing does nothing */
const sheetRef = { sheet: null, acted: false };


/* the three-dot chat menu: new, pin and delete, the mockup's overflow */
export function openChatMenuSheet({ chat, onNew, onPin, onDelete, trigger }) {

    const menu = document.createElement("div");
    menu.className = "home-menu";

    const add = (label, glyph, onClick, { disabled = false } = {}) => {

        const row = document.createElement("button");
        row.type = "button";
        row.className = "s-row";
        row.disabled = disabled;

        const leading = document.createElement("span");
        leading.className = "s-row-leading";
        leading.append(icon(glyph));
        row.append(leading);

        const main = document.createElement("span");
        main.className = "s-row-main";
        const title = document.createElement("span");
        title.className = "s-row-title";
        title.textContent = label;
        main.append(title);
        row.append(main);

        row.addEventListener("click", async () => {
            if (sheetRef.acted) return;
            sheetRef.acted = true;
            await sheet.close();
            onClick();
        });

        menu.append(row);
        return row;
    };

    add("New chat", "edit", onNew);
    add(chat?.pinned ? "Unpin" : "Pin", "pin", onPin, { disabled: !chat });
    /* the delete itself waits on the toast's Undo (F1-5) */
    add("Delete chat", "trash", onDelete, { disabled: !chat });

    const sheet = createSheet({ title: chat ? chat.title : "Chat", content: menu, trigger, label: "Chat menu" });
    sheetRef.sheet = sheet;
    sheetRef.acted = false;
    sheet.open();

    return sheet;
}
