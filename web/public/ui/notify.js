/*
|--------------------------------------------------------------------------
| notify (F0-3 P9 / U4)
|--------------------------------------------------------------------------
|
| An operation the operator started (save a setting, delete a project,
| clear the conversation, sign out…) failed. The failure is about the
| operation, not the conversation, so it is a toast instead of a chat
| bubble. A failure that never reached the server (a network error) gets
| a Retry that runs the operation again.
|
| Failures that belong to the conversation itself (a task that was not
| sent, a scheduled job's run) stay in the conversation (notifyError).
|--------------------------------------------------------------------------
*/

import { showToast } from "./toast.js";


/* the toast stays a little longer than a confirmation: it has to be read */
function errorDuration() {

    return 8000;
}


/*
| notify(text)                       → a plain error toast
| notify(text, { retry })            → the toast offers Retry
| notify(text, { tone: "info" })     → a neutral message
*/
export function notify(text, { retry = null, tone = "error", duration } = {}) {

    const handle = showToast({
        message: String(text || ""),
        actionLabel: typeof retry === "function" ? "Retry" : undefined,
        onAction: typeof retry === "function" ? () => { void retry(); } : undefined,
        duration: duration ?? (tone === "error" ? errorDuration() : 5000)
    });

    handle.el.classList.add(tone === "error" ? "s-toast-error" : "s-toast-info");
    if (tone === "error") handle.el.setAttribute("data-tone", "error");

    return handle;
}


/* an Error thrown by fetch itself (not an HTTP status): worth retrying */
export function isNetworkError(error) {

    return Boolean(error) && (error.name === "TypeError" || /network|fetch|offline|refused|timed? ?out/i.test(String(error.message || "")));
}
