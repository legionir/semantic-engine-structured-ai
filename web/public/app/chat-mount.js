/*
|--------------------------------------------------------------------------
| The conversation's first paint (console load optimisation)
|--------------------------------------------------------------------------
|
| The chat is what the console opens on, and its largest text. main.js
| mounts it from this module before it loads the rest of the console, so
| the conversation is drawn as soon as this small graph (the store, the
| renderer and the chat view) has arrived, instead of after every module
| the console's controllers import. What a click in the chat opens (an
| executed call, a turn's changes, the review, edit and delete) is loaded
| on that click (lazy.js).
|
| mountChat is idempotent: panels-controller's mountViews calls it again
| once the console has loaded, which keeps the chat drawn here (the same
| nodes, so nothing is painted twice).
|--------------------------------------------------------------------------
*/

import { state } from "./store.js";
import { mount, stickToBottom } from "./dom.js";
import { Chat } from "./chat.js";
import { isRewindable } from "./conversation-model.js";
import { lazy } from "./lazy.js";


let mounted = false;


export function mountChat() {

    if (mounted) return;

    const host = document.getElementById("chat");
    if (!host) return;

    mounted = true;

    const openCallByKey = lazy(() => import("./console-core.js"), "openCallByKey");
    const openTaskChanges = lazy(() => import("./changes-controller.js"), "openTaskChanges");
    const openReview = lazy(() => import("./quality-controller.js"), "openReview");
    const editMessage = lazy(() => import("./message-actions.js"), "editMessage");
    const deleteMessage = lazy(() => import("./message-actions.js"), "deleteMessage");

    mount(
        host,
        () => Chat({
            state,
            /* the operator's own choice for a block: it outlives the automatic one */
            onToggleExecution: (key, open) => {
                (open ? state.openExecutionKeys : state.closedExecutionKeys).add(key);
                (open ? state.closedExecutionKeys : state.openExecutionKeys).delete(key);
            },
            onOpenChanges: runId => openTaskChanges(runId),
            onReview: () => openReview(),
            onOpenCall: openCallByKey,
            onEditMessage: editMessage,
            onDeleteMessage: deleteMessage,
            canRewind: isRewindable
        }),
        ["chat"],
        {},
        stickToBottom
    );
}
