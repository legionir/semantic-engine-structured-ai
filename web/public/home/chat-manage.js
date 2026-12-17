/*
|--------------------------------------------------------------------------
| Home chat: delete, pin and rename (F1-5 / C3-9)
|--------------------------------------------------------------------------
|
| A deleted chat leaves the lists at once and a toast offers Undo; the
| DELETE reaches the server only when the toast expires
| (ui/conversation-sheet.js deleteWithUndo). Rename comes from a long press
| in the conversation sheet; the server keeps the name over the title the
| first message would give.
|--------------------------------------------------------------------------
*/

import { deleteWithUndo } from "../ui/conversation-sheet.js";


export function createChatActions({ state, api, refreshList, openChat, draw, forget }) {

    const path = id => `/api/chats/${encodeURIComponent(id)}`;

    async function deleteChat(id = state.chat?.id, { restore } = {}) {

        if (!id) return;

        const chat = state.chats.find(item => item.id === id) || (state.chat?.id === id ? state.chat : null);
        const wasCurrent = state.chat?.id === id;

        state.chats = state.chats.filter(item => item.id !== id);

        if (wasCurrent) {
            state.chat = null;
            forget();
            if (state.chats[0]) await openChat(state.chats[0].id);
        }

        draw();

        deleteWithUndo({
            id,
            message: `Deleted "${chat?.title || "chat"}"`,
            commit: async () => {
                try {
                    await api(path(id), { method: "DELETE" });
                } catch (error) {
                    state.error = error.message;
                }
                try { await refreshList(); } catch { /* the list refreshes on the next change */ }
                draw();
            },
            restore: async () => {
                if (restore) restore();
                try {
                    await refreshList();
                    if (wasCurrent) await openChat(id);
                } catch (error) {
                    state.error = error.message;
                }
                draw();
            }
        });
    }


    /* the conversation sheet's PINNED group; the server keeps the flag in
       the chat's own file and never prunes a pinned chat */
    async function togglePin() {

        const id = state.chat?.id;
        if (!id) return;

        try {
            const { chat } = await api(`${path(id)}/pin`, {
                method: "PUT",
                body: { pinned: !(state.chat.pinned === true) }
            });
            if (state.chat?.id === id) state.chat = { ...state.chat, pinned: chat.pinned };
            await refreshList();
        } catch (error) {
            if (state.chat?.id === id) state.error = error.message;
        }

        draw();
    }


    /* throws on failure, so the sheet puts the old name back */
    async function renameChat(id, title) {

        try {
            const { chat } = await api(`${path(id)}/title`, { method: "PUT", body: { title } });
            const listed = state.chats.find(item => item.id === id);
            if (listed) listed.title = chat.title;
            if (state.chat?.id === id) state.chat = { ...state.chat, title: chat.title };
            draw();
        } catch (error) {
            state.error = error.message;
            draw();
            throw error;
        }
    }

    return { deleteChat, togglePin, renameChat };
}
