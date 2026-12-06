/*
|--------------------------------------------------------------------------
| Home chat: conversation sheet (UI-1.3)
|--------------------------------------------------------------------------
|
| The conversation <select> was unreadable on a phone; this sheet lists
| the chats as rows instead, closes on Back, and returns focus to the
| button that opened it.
|--------------------------------------------------------------------------
*/

import { createSheet } from "../ui/sheet.js";
import { listRow } from "../ui/list-row.js";
import { icon } from "../ui/icon.js";
import { directionOf } from "../app/direction.js";
import { when } from "./chat-view.js";


export function openConversationSheet({ chats, current, onPick, trigger }) {

    const list = document.createElement("div");
    list.className = "chat-sheet-list";

    for (const chat of chats) {

        const row = listRow({
            title: chat.title,
            subtitle: when(chat.updated_at),
            onClick: () => {
                sheet.close();
                onPick(chat.id);
            }
        });

        row.querySelector(".s-row-title")?.setAttribute("dir", directionOf(chat.title));

        if (chat.id === current) {
            const trailing = document.createElement("span");
            trailing.className = "s-row-trailing";
            trailing.append(icon("check"));
            row.append(trailing);
        }

        list.append(row);
    }

    const sheet = createSheet({
        title: "Conversations",
        content: list,
        trigger,
        label: "Conversations"
    });

    sheet.open();

    return sheet;
}
