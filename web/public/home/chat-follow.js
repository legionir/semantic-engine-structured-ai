/*
|--------------------------------------------------------------------------
| Home chat: following the newest message (review #14)
|--------------------------------------------------------------------------
|
| The log keeps the newest message in view, but only for a reader who is
| already at its bottom (within 48px: the rule of app/dom.js stickToBottom,
| not imported because dom.js pulls in the console's store). Someone who
| scrolled up to read is not pulled down; the chat shows a "Jump to
| latest" button instead, with a dot once something new arrived. `force` (opening a chat,
| the reader's own send, the button itself) always goes to the end.
|
|     const follow = createFollower({ list: () => el, redraw: draw });
|     follow.toEnd();                // after new content
|     follow.toEnd({ force: true }); // after the reader's own action
|     <div onScroll=${follow.onScroll}>
|--------------------------------------------------------------------------
*/

export const NEAR_BOTTOM_PX = 48;

export function isNearBottom(element) {

    const gap = element.scrollHeight - element.scrollTop - element.clientHeight;
    return !(gap > NEAR_BOTTOM_PX);
}


export function createFollower({ list, redraw }) {

    const view = { atBottom: true, unseen: false };

    function toEnd({ force = false } = {}) {

        if (force) {
            view.atBottom = true;
            view.unseen = false;
        } else if (!view.atBottom) {
            if (!view.unseen) {
                view.unseen = true;
                redraw();
            }
            return;
        }

        requestAnimationFrame(() => {
            const element = list();
            if (element) element.scrollTop = element.scrollHeight;
        });
    }

    function onScroll(event) {

        const atBottom = isNearBottom(event.currentTarget);

        if (atBottom === view.atBottom) return;

        view.atBottom = atBottom;
        if (atBottom) view.unseen = false;
        redraw();
    }

    function jump() {

        toEnd({ force: true });
        redraw();
    }

    return { view, toEnd, onScroll, jump };
}
