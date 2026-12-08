/*
|--------------------------------------------------------------------------
| Empty state (F0-3 / P7)
|--------------------------------------------------------------------------
|
| What a list or page says when it has nothing to show, or cannot reach
| the server (Offline): an optional icon, a title, one line of body and
| at most one action — a real button at least 44px tall.
|--------------------------------------------------------------------------
*/

import { icon } from "./icon.js";


export function emptyState({ glyph, title, body, action, onAction, role } = {}) {

    const box = document.createElement("div");
    box.className = "s-empty";
    if (role) box.setAttribute("role", role);

    if (glyph) {
        const media = document.createElement("span");
        media.className = "s-empty-icon";
        media.append(icon(glyph, { size: 32 }));
        box.append(media);
    }

    if (title) {
        const heading = document.createElement("p");
        heading.className = "s-empty-title";
        heading.textContent = title;
        box.append(heading);
    }

    if (body) {
        const text = document.createElement("p");
        text.className = "s-empty-body";
        text.textContent = body;
        box.append(text);
    }

    if (action && onAction) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "s-btn s-empty-action";
        button.textContent = action;
        button.addEventListener("click", onAction);
        box.append(button);
    }

    return box;
}
