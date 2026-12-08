/*
|--------------------------------------------------------------------------
| Banner (F0-3 / P8)
|--------------------------------------------------------------------------
|
| One line across the top of a page or above a composer: info, warn or
| danger. A danger banner is an alert and cannot be dismissed; the others
| may carry Dismiss. At most one action, a button at least 44px tall.
|--------------------------------------------------------------------------
*/

export const BANNER_TONES = Object.freeze(["info", "warn", "danger"]);


export function banner({ tone = "info", text, action, onAction, onDismiss } = {}) {

    const kind = BANNER_TONES.includes(tone) ? tone : "info";
    const box = document.createElement("div");
    box.className = `s-banner s-banner--${kind}`;
    box.setAttribute("role", kind === "danger" ? "alert" : "status");

    const line = document.createElement("span");
    line.className = "s-banner-text";
    line.textContent = text || "";
    box.append(line);

    if (action && onAction) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "s-banner-action";
        button.textContent = action;
        button.addEventListener("click", onAction);
        box.append(button);
    }

    if (onDismiss && kind !== "danger") {
        const close = document.createElement("button");
        close.type = "button";
        close.className = "s-banner-dismiss";
        close.setAttribute("aria-label", "Dismiss");
        close.textContent = "×";
        close.addEventListener("click", () => {
            box.remove();
            onDismiss();
        });
        box.append(close);
    }

    return box;
}
