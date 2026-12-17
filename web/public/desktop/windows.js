const area = document.getElementById("os-windows");
const taskbar = document.getElementById("os-taskbar");
const blank = document.getElementById("os-blank");
const rows = new Map();
const narrow = matchMedia("(max-width: 700px)");
let serial = 0;
let active = null;

function element(tag, name, text) {
    const node = document.createElement(tag);
    if (name) node.className = name;
    if (text) node.textContent = text;
    return node;
}

function control(label, icon, click, name) {
    const node = element("button", name, icon);
    node.type = "button";
    node.title = label;
    node.setAttribute("aria-label", label);
    if (click) node.addEventListener("click", click);
    return node;
}

function clamp(value, low, high) { return Math.min(Math.max(value, low), high); }

function layout(row) {
    const w = area.clientWidth;
    const h = area.clientHeight;
    const width = clamp(row.bounds.w, Math.min(w, 290), w);
    const height = clamp(row.bounds.h, Math.min(h, 160), h);
    const shown = { x: clamp(row.bounds.x, 0, w - width), y: clamp(row.bounds.y, 0, h - height), w: width, h: height };
    for (const [key, value] of Object.entries(shown)) row.node.style.setProperty(`--os-${key}`, `${value}px`);
    return shown;
}

function refresh() {
    const visible = [...rows.values()].filter(row => !row.node.hidden);
    if (!visible.includes(active)) active = visible.at(-1) || null;
    blank.hidden = visible.length > 0;
    taskbar.querySelector("p")?.remove();
    if (!rows.size) taskbar.append(element("p", "", "No open windows"));
    for (const row of rows.values()) {
        row.node.classList.toggle("is-active", row === active);
        row.task.setAttribute("aria-pressed", String(row === active && !row.node.hidden));
    }
}

function activate(row, focus = false) {
    row.node.hidden = false;
    active = row;
    // Map order tracks recency for choosing the next active window, not taskbar order.
    rows.delete(row.id);
    rows.set(row.id, row);
    [...rows.values()].forEach((item, index) => item.node.style.setProperty("--os-z", index + 1));
    layout(row);
    refresh();
    if (focus) row.node.focus();
}

function minimize(row) {
    row.node.hidden = true;
    refresh();
    row.task.focus();
}

function close(row) {
    rows.delete(row.id);
    row.node.remove();
    row.task.remove();
    refresh();
    if (row.trigger.isConnected) row.trigger.focus();
    else document.getElementById("os-search").focus();
}

function pointerAction(handle, row, resize) {
    handle.addEventListener("pointerdown", event => {
        if (narrow.matches || row.node.classList.contains("is-max") || event.button !== 0 || (!resize && event.target.closest("button"))) return;
        const start = layout(row);
        const origin = { x: event.clientX, y: event.clientY };
        const move = next => {
            if (next.pointerId !== event.pointerId) return;
            const dx = next.clientX - origin.x;
            const dy = next.clientY - origin.y;
            row.bounds = resize
                ? { ...start, w: Math.min(area.clientWidth - start.x, start.w + dx), h: Math.min(area.clientHeight - start.y, start.h + dy) }
                : { ...start, x: start.x + dx, y: start.y + dy };
            row.bounds = layout(row);
        };
        handle.addEventListener("pointermove", move);
        handle.addEventListener("lostpointercapture", () => handle.removeEventListener("pointermove", move), { once: true });
        handle.setPointerCapture(event.pointerId);
    });
    handle.addEventListener("keydown", event => {
        if (event.target !== handle || narrow.matches || row.node.classList.contains("is-max")) return;
        const vector = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
        if (!vector) return;
        event.preventDefault();
        const [dx, dy] = vector.map(n => n * (event.shiftKey ? 32 : 8));
        const start = layout(row);
        row.bounds = resize
            ? { ...start, w: Math.min(area.clientWidth - start.x, start.w + dx), h: Math.min(area.clientHeight - start.y, start.h + dy) }
            : { ...start, x: start.x + dx, y: start.y + dy };
        row.bounds = layout(row);
    });
}

export function openWindow(app, trigger) {
    if (rows.has(app.id)) {
        activate(rows.get(app.id), true);
        return;
    }
    const node = element("article", "os-window");
    const title = element("div", "os-title");
    const heading = element("h2", "", app.title);
    heading.id = `os-window-${++serial}`;
    node.setAttribute("aria-labelledby", heading.id);
    node.tabIndex = -1;
    title.tabIndex = 0;
    title.title = "Move with the arrow keys or drag";
    const offset = 22 + (rows.size % 8) * 32;
    const row = { id: app.id, node, trigger, bounds: { x: offset, y: offset, w: 470, h: 260 }, task: null };
    const closeButton = control(`Close ${app.title}`, "×", () => close(row));
    const maxButton = control(`Maximize ${app.title}`, "□", () => {
        const maximized = node.classList.toggle("is-max");
        maxButton.title = `${maximized ? "Restore" : "Maximize"} ${app.title}`;
        maxButton.setAttribute("aria-label", maxButton.title);
        activate(row);
    }, "os-max");
    title.append(heading, control(`Minimize ${app.title}`, "−", () => minimize(row)), maxButton, closeButton);
    const pane = element("div", "os-pane");
    app.render(pane);
    const resize = control(`Resize ${app.title} with arrow keys or drag`, "↘", null, "os-resize");
    pointerAction(title, row, false);
    pointerAction(resize, row, true);
    node.append(title, pane, resize);
    node.addEventListener("pointerdown", () => activate(row));
    node.addEventListener("focusin", () => activate(row));
    row.task = control(app.title, app.title, () => {
        if (!node.hidden && active === row) minimize(row);
        else activate(row, true);
    });
    area.append(node);
    taskbar.append(row.task);
    activate(row, true);
}

new ResizeObserver(() => { for (const row of rows.values()) layout(row); }).observe(area);
refresh();
