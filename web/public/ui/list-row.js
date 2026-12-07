/*
|--------------------------------------------------------------------------
| List row (UI-0.4)
|--------------------------------------------------------------------------
|
| One row anatomy for Home, Chat and Projects lists: optional leading
| media, title, subtitle and trailing meta. With `onClick` the row becomes
| a real button at least 44px tall.
|--------------------------------------------------------------------------
*/

export function listRow({ leading, title, subtitle, trailing, onClick, label } = {}) {

    const row = document.createElement(onClick ? "button" : "div");
    row.className = "s-row";

    if (onClick) {
        row.type = "button";
        if (label) row.setAttribute("aria-label", label);
        row.addEventListener("click", onClick);
    }

    if (leading) {
        const slot = document.createElement("span");
        slot.className = "s-row-leading";
        slot.append(leading);
        row.append(slot);
    }

    const main = document.createElement("span");
    main.className = "s-row-main";

    if (title) {
        const heading = document.createElement("span");
        heading.className = "s-row-title";
        heading.textContent = title;
        main.append(heading);
    }

    if (subtitle) {
        const sub = document.createElement("span");
        sub.className = "s-row-subtitle";
        sub.textContent = subtitle;
        main.append(sub);
    }

    row.append(main);

    if (trailing) {
        const slot = document.createElement("span");
        slot.className = "s-row-trailing";
        slot.append(trailing);
        row.append(slot);
    }

    return row;
}
