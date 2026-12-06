/*
|--------------------------------------------------------------------------
| Home chat: conversation sheet (UI-1.3, mockup: dark-sheet)
|--------------------------------------------------------------------------
|
| The conversation <select> was unreadable on a phone; this sheet lists
| the chats as rows with the last message as a preview, grouped into
| PINNED, TODAY and YESTERDAY (older chats fall under YESTERDAY with the
| day they were last touched as the time), with a search over all of
| them, a new-chat button, and Back to close.
|--------------------------------------------------------------------------
*/

import { createSheet } from "../ui/sheet.js";
import { listRow } from "../ui/list-row.js";
import { icon } from "../ui/icon.js";
import { directionOf } from "../app/direction.js";
import { when } from "./chat-view.js";


function groupOf(chat) {

    if (chat.pinned === true) return "PINNED";

    const at = new Date(chat.updated_at);
    const now = new Date();
    const day = 86400000;
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const touched = Number.isNaN(at.getTime()) ? 0 : at.getTime();

    if (touched >= todayStart) return "TODAY";
    if (touched >= todayStart - day) return "YESTERDAY";

    return "YESTERDAY";
}


/* pinned first, then newest first inside each group */
function grouped(chats) {

    const groups = { PINNED: [], TODAY: [], YESTERDAY: [] };

    for (const chat of chats) groups[groupOf(chat)].push(chat);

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
        onClick: () => {
            sheetRef.sheet.close();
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

    for (const name of ["PINNED", "TODAY", "YESTERDAY"]) {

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


const sheetRef = { sheet: null };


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
    newButton.addEventListener("click", () => {
        sheetRef.sheet.close();
        if (onNew) onNew();
    });

    head.append(search, newButton);
    body.append(head);

    const list = buildList({ chats, current, onPick });
    body.append(list);
    wireSearch(search, list);

    const sheet = createSheet({ title: "Conversations", content: body, trigger, label: "Conversations" });
    sheetRef.sheet = sheet;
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

        row.addEventListener("click", () => {
            /* two-step destructive rows: the first tap arms, the second acts */
            if (twoStep && !row.classList.contains("is-armed")) {
                row.classList.add("is-armed");
                title.textContent = twoStep.armed;
                return;
            }
            sheet.close();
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
    sheet.open();

    return sheet;
}
