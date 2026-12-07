/*
|--------------------------------------------------------------------------
| Home chat: conversation sheet (UI-1.3, mockup: dark-sheet)
|--------------------------------------------------------------------------
|
| The conversation <select> was unreadable on a phone; this sheet lists
| the chats as rows with the last message as a preview, grouped into
| PINNED, TODAY, YESTERDAY, PREVIOUS 7 DAYS and OLDER (by the local
| calendar day each was last touched), with a search over all of them,
| a new-chat button, and Back to close. A row acts only after the sheet
| has closed and popped its history entry, so what it opens next is not
| undone by the sheet's late popstate.
|--------------------------------------------------------------------------
*/

import { createSheet } from "../ui/sheet.js";
import { listRow } from "../ui/list-row.js";
import { icon } from "../ui/icon.js";
import { directionOf } from "../app/direction.js";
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


/* pinned first, then newest first inside each group */
export function grouped(chats, now = new Date()) {

    const groups = Object.fromEntries(GROUPS.map(name => [name, []]));

    for (const chat of chats) groups[groupOf(chat, now)].push(chat);

    for (const key of Object.keys(groups)) {
        groups[key].sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));
    }

    return groups;
}


function rowFor(chat, current, onPick) {

    const row = listRow({
        title: chat.title,
        subtitle: chat.preview || "No messages yet",
        trailing: when(chat.updated_at),
        onClick: async () => {
            if (sheetRef.acted) return;
            sheetRef.acted = true;
            await sheetRef.sheet.close();
            onPick(chat.id);
        }
    });

    row.querySelector(".s-row-title")?.setAttribute("dir", directionOf(chat.title));

    const leading = document.createElement("span");
    leading.className = "s-row-leading";
    leading.append(icon(chat.pinned ? "pin" : "chat"));
    row.prepend(leading);

    if (chat.id === current) {
        const trailing = row.querySelector(".s-row-trailing");
        const mark = document.createElement("span");
        mark.className = "s-row-current";
        mark.append(icon("check"));
        (trailing || row).append(mark);
    }

    return row;
}


function buildList({ chats, current, onPick }) {

    const list = document.createElement("div");
    list.className = "chat-sheet-list";
    const groups = grouped(chats);
    let count = 0;

    for (const name of GROUPS) {

        if (groups[name].length === 0) continue;

        const heading = document.createElement("h3");
        heading.className = "chat-sheet-group";
        heading.textContent = name;
        list.append(heading);

        for (const chat of groups[name]) {
            list.append(rowFor(chat, current, onPick));
            count++;
        }
    }

    if (count === 0) {
        const empty = document.createElement("p");
        empty.className = "home-muted chat-sheet-empty";
        empty.textContent = "No chats match.";
        list.append(empty);
    }

    return list;
}


/* the sheet is built once per open; search filters the rows it already has */
function wireSearch(input, list) {

    input.addEventListener("input", () => {

        const query = input.value.trim().toLowerCase();

        for (const row of list.querySelectorAll(".s-row")) {
            row.hidden = query && !row.textContent.toLowerCase().includes(query);
        }

        for (const heading of list.querySelectorAll(".chat-sheet-group")) {
            const section = [];
            let node = heading.nextElementSibling;

            while (node && !node.classList.contains("chat-sheet-group")) {
                if (!node.hidden) section.push(node);
                node = node.nextElementSibling;
            }

            heading.hidden = section.length === 0;
        }
    });
}


/* `acted`: a second tap while the sheet is closing does nothing */
const sheetRef = { sheet: null, acted: false };


export function openConversationSheet({ chats, current, onPick, onNew, trigger }) {

    const body = document.createElement("div");
    body.className = "chat-sheet";

    const head = document.createElement("div");
    head.className = "chat-sheet-head";

    const search = document.createElement("input");
    search.type = "search";
    search.className = "home-search chat-sheet-search";
    search.placeholder = "Search chats";
    search.setAttribute("aria-label", "Search chats");

    const newButton = document.createElement("button");
    newButton.type = "button";
    newButton.className = "chat-sheet-new";
    newButton.setAttribute("aria-label", "New chat");
    newButton.title = "New chat";
    newButton.append(icon("edit"));
    newButton.addEventListener("click", async () => {
        if (sheetRef.acted) return;
        sheetRef.acted = true;
        await sheetRef.sheet.close();
        if (onNew) onNew();
    });

    head.append(search, newButton);
    body.append(head);

    const list = buildList({ chats, current, onPick });
    body.append(list);
    wireSearch(search, list);

    const sheet = createSheet({ title: "Conversations", content: body, trigger, label: "Conversations" });
    sheetRef.sheet = sheet;
    sheetRef.acted = false;
    sheet.open();

    return sheet;
}


/* the three-dot chat menu: new, pin and delete, the mockup's overflow */
export function openChatMenuSheet({ chat, onNew, onPin, onDelete, trigger }) {

    const menu = document.createElement("div");
    menu.className = "home-menu";

    const add = (label, glyph, onClick, { disabled = false, twoStep = null } = {}) => {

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
            /* two-step destructive rows: the first tap arms, the second acts */
            if (twoStep && !row.classList.contains("is-armed")) {
                row.classList.add("is-armed");
                title.textContent = twoStep.armed;
                return;
            }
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
    add("Delete chat", "trash", onDelete, { disabled: !chat, twoStep: { armed: "Tap again to delete" } });

    const sheet = createSheet({ title: chat ? chat.title : "Chat", content: menu, trigger, label: "Chat menu" });
    sheetRef.sheet = sheet;
    sheetRef.acted = false;
    sheet.open();

    return sheet;
}
