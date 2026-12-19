import { canSaveForOwner, loadSession, saveSession } from "./session.js";

const area = document.getElementById("os-windows");
const taskbar = document.getElementById("os-taskbar");
const blank = document.getElementById("os-blank");
const pinsBar = document.getElementById("os-pins");
const pinManager = document.getElementById("os-pin-manager");
const pinList = document.getElementById("os-pin-list");
const pinStatus = document.getElementById("os-pin-status");
const shortcutStatus = document.getElementById("os-shortcut-status");
const selector = document.getElementById("os-space");
const mover = document.getElementById("os-move");
const addSpace = document.getElementById("os-add-space");
const removeSpace = document.getElementById("os-remove-space");
const spaceStatus = document.getElementById("os-space-status");
const rows = new Map();
const pins = new Map();
const saved = loadSession();
const spaces = new Set(saved?.spaces || ["space-1"]);
let selected = saved?.selected || "space-1";
let restoring = false;
const narrow = matchMedia("(max-width: 700px)");
let serial = 0;
let active = null;
let pinIntent = 0;

function element(tag, name, text) {
    const node = document.createElement(tag);
    if (name) node.className = name;
    if (text) node.textContent = text;
    return node;
}

function control(label, icon, click, name) {
    const node = element("button", name, icon);
    node.type = "button";
    if (label) {
        node.title = label;
        node.setAttribute("aria-label", label);
    }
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

function snapshot(include = () => true) {
    return { spaces: [...spaces], selected, pins: [...pins.keys()].filter(include),
        windows: [...rows.values()].filter(row => include(row.id)).map(row => ({
            id: row.id, space: row.space, bounds: { x: Math.round(row.bounds.x), y: Math.round(row.bounds.y),
                w: Math.max(1, Math.round(row.bounds.w)), h: Math.max(1, Math.round(row.bounds.h)) },
            maximized: row.node.classList.contains("is-max"), minimized: row.minimized
        })) };
}

function persist() {
    if (!restoring) saveSession(snapshot());
}

export function ownerSnapshot() { return snapshot(canSaveForOwner); }

function spaceName(id) { return `Desktop ${id.slice(6)}`; }

function options() {
    return [...spaces].sort((left, right) => Number(left.slice(6)) - Number(right.slice(6)))
        .map(id => new Option(spaceName(id), id));
}

function refreshSpaces() {
    selector.replaceChildren(...options());
    selector.value = selected;
    mover.replaceChildren(new Option("Choose a desktop", ""), ...options().filter(option => option.value !== selected));
    mover.disabled = !active || spaces.size <= 1;
    addSpace.disabled = spaces.size >= 6;
    removeSpace.disabled = selected === "space-1";
    blank.querySelector(".os-kicker").textContent = `DESKTOP ${selected.slice(6).padStart(2, "0")}`;
}

export function reflectLauncherSelection() {
    for (const button of document.querySelectorAll(".os-launcher [data-launch-id]")) {
        if (button.dataset.launchId === active?.id) button.setAttribute("aria-current", "true");
        else button.removeAttribute("aria-current");
    }
}

function refresh() {
    const visible = [];
    for (const row of rows.values()) {
        row.node.hidden = row.minimized || row.space !== selected;
        if (row.node.hidden) row.controller?.hide?.();
        if (!row.node.hidden) {
            visible.push(row);
            if (!row.visible) row.controller?.show?.();
        }
        row.visible = !row.node.hidden;
    }
    // Restore replays windows from back to front. Do not keep the first restored
    // window active once a later, frontmost window has been added.
    if (restoring || !visible.includes(active)) active = visible.at(-1) || null;
    blank.hidden = visible.length > 0;
    const empty = taskbar.querySelector("p");
    if (rows.size && empty) empty.remove();
    else if (!rows.size && !empty) taskbar.append(element("p", "", "No open windows"));
    for (const row of rows.values()) {
        const isActive = row === active && !row.node.hidden;
        row.node.classList.toggle("is-active", isActive);
        const desktop = spaceName(row.space);
        const state = row.minimized ? "Minimized" : isActive ? "Active" : "Open";
        const action = row.minimized ? "Restore" : isActive ? "Minimize" : "Focus";
        const description = `${desktop} · ${state}`;
        if (row.taskState.textContent !== description) row.taskState.textContent = description;
        row.task.title = `${action} ${row.title} · ${desktop}`;
        row.task.setAttribute("aria-current", String(isActive));
        row.pin.setAttribute("aria-pressed", String(pins.has(row.id)));
        row.pin.textContent = pins.has(row.id) ? "Unpin from taskbar" : "Pin to taskbar";
    }
    reflectLauncherSelection();
    refreshSpaces();
    pinsBar.hidden = pins.size === 0;
    pinManager.hidden = pins.size === 0;
    persist();
}

function activate(row, focus = false) {
    row.minimized = false;
    selected = row.space;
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
    row.minimized = true;
    refresh();
    row.task.focus();
}

function close(row) {
    if (row.controller?.requestClose) return row.controller.requestClose(() => remove(row));
    remove(row);
}

function remove(row) {
    row.controller?.dispose?.();
    rows.delete(row.id);
    row.node.remove();
    row.task.remove();
    refresh();
    const focusTarget = pins.get(row.id) || row.trigger;
    if (focusTarget?.isConnected && focusTarget.getClientRects().length) focusTarget.focus();
    else (active?.task || document.getElementById("os-search")).focus();
}

function reorderPin(id, shift) {
    const ordered = [...pins.entries()];
    const index = ordered.findIndex(item => item[0] === id);
    const target = index + shift;
    if (index < 0 || target < 0 || target >= ordered.length) return;
    [ordered[index], ordered[target]] = [ordered[target], ordered[index]];
    pins.clear();
    for (const [key, button] of ordered) {
        pins.set(key, button);
        pinsBar.append(button);
    }
    paintPins(id);
    pinStatus.textContent = `${pins.get(id).textContent} is now shortcut ${target + 1}.`;
    persist();
}

function removePin(id) {
    const cut = pins.get(id);
    if (!cut) return;
    pinStatus.textContent = `Removed shortcut for ${cut.textContent}.`;
    shortcutStatus.textContent = "";
    cut.remove();
    pins.delete(id);
    paintPins();
    refresh();
    const next = pinManager.hidden ? document.getElementById("os-search") : pinManager.querySelector("summary");
    next.focus();
}

function paintPins(restoreFocus) {
    pinList.replaceChildren();
    let target;
    [...pins].forEach(([id, current], index) => {
        const name = current.textContent;
        const row = element("li");
        const label = element("span", "os-pin-name", name);
        const earlier = control(`Move ${name} earlier`, "↑", () => reorderPin(id, -1));
        const later = control(`Move ${name} later`, "↓", () => reorderPin(id, 1));
        const remove = control(`Remove shortcut for ${name}`, "×", () => removePin(id));
        earlier.disabled = index === 0;
        later.disabled = index === pins.size - 1;
        const actions = element("span", "os-pin-actions");
        actions.append(earlier, later, remove);
        row.append(label, actions);
        pinList.append(row);
        if (id === restoreFocus) target = earlier.disabled ? later : earlier;
    });
    target?.focus();
}

async function reopenPin(app, trigger, button) {
    const intent = ++pinIntent;
    if (!app.lookup) { shortcutStatus.textContent = ""; openWindow(app, trigger); return; }
    button.disabled = true;
    shortcutStatus.textContent = "Checking shortcut…";
    try {
        const fresh = await app.lookup();
        if (intent !== pinIntent || pins.get(app.id) !== button) return;
        if (!fresh) {
            app.unavailable?.();
            const row = rows.get(app.id);
            if (row) remove(row);
            shortcutStatus.textContent = `${button.textContent} is no longer available in this session. You can remove the shortcut without deleting anything.`;
            return;
        }
        button.textContent = fresh.title;
        button.title = `Open pinned ${fresh.title}`;
        button.setAttribute("aria-label", button.title);
        paintPins();
        shortcutStatus.textContent = "";
        openWindow(fresh, trigger);
    } catch {
        if (intent === pinIntent && pins.get(app.id) === button) shortcutStatus.textContent = "Couldn’t verify this shortcut. Try again.";
    } finally {
        button.disabled = false;
    }
}

function togglePin(app, trigger, { addOnly = false } = {}) {
    if (pins.has(app.id) && !addOnly) {
        shortcutStatus.textContent = "";
        pins.get(app.id).remove();
        pins.delete(app.id);
    } else if (!pins.has(app.id)) {
        const button = control(`Open pinned ${app.title}`, app.title, () => reopenPin(app, trigger, button));
        pins.set(app.id, button);
        pinsBar.append(button);
    }
    paintPins();
    refresh();
}

export function addShortcut(app, trigger) {
    if (pins.has(app.id)) {
        shortcutStatus.textContent = `${app.title} is already pinned.`;
        return;
    }
    togglePin(app, trigger, { addOnly: true });
    pinStatus.textContent = "";
    shortcutStatus.textContent = `Pinned ${app.title}.`;
}

selector.addEventListener("change", () => {
    if (!spaces.has(selector.value)) return;
    selected = selector.value;
    refresh();
    spaceStatus.textContent = `Showing ${spaceName(selected)}.`;
});
addSpace.addEventListener("click", () => {
    if (spaces.size >= 6) return;
    let index = 2;
    while (spaces.has(`space-${index}`)) index++;
    selected = `space-${index}`;
    spaces.add(selected);
    refresh();
    selector.focus();
    spaceStatus.textContent = `Created ${spaceName(selected)}.`;
});
removeSpace.addEventListener("click", () => {
    if (selected === "space-1") return;
    const removed = selected;
    let transferred = 0;
    for (const row of rows.values()) {
        if (row.space !== removed) continue;
        row.space = "space-1";
        transferred++;
    }
    spaces.delete(removed);
    selected = "space-1";
    refresh();
    selector.focus();
    spaceStatus.textContent = `Removed ${spaceName(removed)}.${transferred ? ` Moved ${transferred} ${transferred === 1 ? "window" : "windows"} to Desktop 1.` : ""}`;
});
mover.addEventListener("change", () => {
    if (!active || !spaces.has(mover.value) || mover.value === selected) return;
    const row = active;
    row.space = mover.value;
    refresh();
    selector.focus();
    spaceStatus.textContent = `Moved ${row.title} to ${spaceName(row.space)}. It is still available in the taskbar.`;
});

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
        handle.addEventListener("lostpointercapture", () => {
            handle.removeEventListener("pointermove", move);
            persist();
        }, { once: true });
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
        persist();
    });
}

// The original glyph remains the built-in/forced-color presentation. The
// Glass treatment draws the same shell actions using local line icons.
function titleControl(label, glyph, action, kind, shapes) {
    const button = control(label, null, action, kind);
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("class", "os-control-icon");
    svg.setAttribute("aria-hidden", "true");
    for (const [name, d] of shapes) {
        const path = document.createElementNS(svg.namespaceURI, "path");
        path.setAttribute("class", name);
        path.setAttribute("d", d);
        svg.append(path);
    }
    button.append(element("span", "os-control-glyph", glyph), svg);
    return button;
}

export function openWindow(app, trigger, restored) {
    if (rows.has(app.id)) {
        activate(rows.get(app.id), true);
        return;
    }
    const node = element("article", "os-window");
    const title = element("div", "os-title");
    const heading = element("h2");
    heading.append(element("span", "", app.title));
    heading.id = `os-window-${++serial}`;
    node.id = `${heading.id}-panel`;
    node.setAttribute("aria-labelledby", heading.id);
    node.tabIndex = -1;
    title.tabIndex = 0;
    title.title = "Move with the arrow keys or drag";
    const offset = 22 + (rows.size % 8) * 32;
    const row = { id: app.id, title: app.title, node, trigger, space: restored?.space || selected, minimized: restored?.minimized || false,
        bounds: restored?.bounds || { x: offset, y: offset, w: 470, h: app.preferredHeight ?? 260 }, task: null, pin: null };
    const closeButton = titleControl(`Close ${app.title}`, "×", () => close(row), "os-close", [["os-close-shape", "m7 7 10 10M17 7 7 17"]]);
    const changeMaxLabel = maximized => {
        maxButton.title = `${maximized ? "Restore" : "Maximize"} ${app.title}`;
        maxButton.setAttribute("aria-label", maxButton.title);
    };
    const maxButton = titleControl(`Maximize ${app.title}`, "□", () => {
        const maximized = node.classList.toggle("is-max");
        changeMaxLabel(maximized);
        activate(row);
    }, "os-max", [["os-max-shape", "M9 6h6a3 3 0 0 1 3 3v6a3 3 0 0 1-3 3H9a3 3 0 0 1-3-3V9a3 3 0 0 1 3-3Z"],
        ["os-restore-shape", "M9 6a2 2 0 0 1 2-2h6a3 3 0 0 1 3 3v6a2 2 0 0 1-2 2M7 9h6a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-6a2 2 0 0 1 2-2Z"]]);
    if (restored?.maximized) {
        node.classList.add("is-max");
        changeMaxLabel(true);
    }
    title.append(heading, titleControl(`Minimize ${app.title}`, "−", () => minimize(row), "os-min", [["os-min-shape", "M6 12h12"]]), maxButton, closeButton);
    const pane = element("div", "os-pane");
    row.controller = app.render(pane);
    row.pin = element("button", "os-pin-control");
    row.pin.type = "button";
    row.pin.addEventListener("click", () => togglePin(app, trigger));
    pane.append(row.pin);
    const resize = control(`Resize ${app.title} with arrow keys or drag`, "↘", null, "os-resize");
    pointerAction(title, row, false);
    pointerAction(resize, row, true);
    node.append(title, pane, resize);
    node.addEventListener("pointerdown", () => activate(row));
    node.addEventListener("focusin", () => activate(row));
    row.task = control(null, null, () => {
        if (!node.hidden && active === row) minimize(row);
        else activate(row, true);
    });
    row.taskState = element("span", "os-task-state");
    row.task.dataset.windowTitle = app.title;
    row.task.setAttribute("aria-controls", node.id);
    row.task.append(element("span", "os-task-name", app.title), " ", row.taskState);
    area.append(node);
    taskbar.append(row.task);
    if (restored) {
        rows.set(row.id, row);
        row.node.style.setProperty("--os-z", rows.size);
        layout(row);
        refresh();
    } else activate(row, true);
}

export function applyOwnerSnapshot(saved, known, missingPin) {
    if ([...rows.values()].some(row => row.controller?.requestClose)) return { applied: false, reason: "Close Notes before restoring a saved Desktop. Its draft will stay open until you close it." };
    const omitted = saved.windows.filter(row => !known.has(row.id)).length;
    restoring = true;
    try {
        pinIntent++;
        for (const row of rows.values()) {
            row.controller?.dispose?.();
            row.node.remove();
            row.task.remove();
        }
        for (const button of pins.values()) button.remove();
        rows.clear();
        pins.clear();
        active = null;
        shortcutStatus.textContent = "";
        pinStatus.textContent = "";
        spaces.clear();
        for (const id of saved.spaces) spaces.add(id);
        selected = saved.selected;
        for (const id of saved.pins) {
            const item = known.get(id) || missingPin(id);
            if (item) togglePin(item, null, { addOnly: true });
        }
        for (const row of saved.windows) if (known.has(row.id)) openWindow(known.get(row.id), null, row);
        return { applied: true, omitted };
    } finally {
        restoring = false;
        paintPins();
        refresh();
    }
}

export function restoreWindows(builtIns) {
    if (!saved) { refresh(); return; }
    const known = new Map(builtIns.map(app => [app.id, app]));
    restoring = true;
    try {
        for (const id of saved.pins) if (known.has(id)) togglePin(known.get(id), null, { addOnly: true });
        for (const row of saved.windows) if (known.has(row.id)) openWindow(known.get(row.id), null, row);
    } finally {
        restoring = false;
        refresh();
    }
}

new ResizeObserver(() => { for (const row of rows.values()) layout(row); }).observe(area);
// Defer the first write until any saved built-in windows have been restored.
