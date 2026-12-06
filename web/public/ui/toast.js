/*
|--------------------------------------------------------------------------
| Toast (UI-0.4)
|--------------------------------------------------------------------------
|
| Transient confirmation with an optional action (the delete-widgets flow
| needs Undo instead of a native confirm). One region holds the stack so
| screen readers announce it once, through aria-live.
|--------------------------------------------------------------------------
*/

let region = null;

function ensureRegion() {

    if (region && region.isConnected) return region;

    region = document.createElement("div");
    region.className = "s-toast-region";
    region.setAttribute("role", "status");
    region.setAttribute("aria-live", "polite");
    document.body.append(region);

    return region;
}

export function showToast({ message, actionLabel, onAction, duration = 5000 } = {}) {

    const toast = document.createElement("div");
    toast.className = "s-toast";

    const text = document.createElement("span");
    text.className = "s-toast-text";
    text.textContent = message || "";
    toast.append(text);

    let timer = null;
    let removed = false;

    function dismiss() {

        if (removed) return;
        removed = true;

        if (timer) clearTimeout(timer);
        timer = null;

        toast.remove();

        if (region && !region.firstElementChild) {
            region.remove();
            region = null;
        }
    }

    if (actionLabel && onAction) {

        const action = document.createElement("button");
        action.type = "button";
        action.className = "s-toast-action";
        action.textContent = actionLabel;
        action.addEventListener("click", () => {
            dismiss();
            onAction();
        });

        toast.append(action);
    }

    ensureRegion().append(toast);

    if (duration > 0) {
        timer = setTimeout(dismiss, duration);
    }

    return { dismiss, el: toast };
}
