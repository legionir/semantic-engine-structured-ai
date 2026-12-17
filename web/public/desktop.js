"use strict";

const APPS = [
    { id: "assistant", label: "Agent Assistant", href: "/console?desktop=1", icon: "assistant", workspace: 0 },
    { id: "home", label: "Home Dashboard", href: "/?desktop=1", icon: "home", workspace: 0 },
    { id: "files", label: "File Manager", href: "/console?desktop=1&app=files", icon: "files", workspace: 1 },
    { id: "projects", label: "Projects", href: "/?tab=projects&desktop=1", icon: "projects", workspace: 1 }
];
const WORKSPACES = ["Studio", "Build", "Research"];
const windows = new Map();
let activeWorkspace = 0;
let zIndex = 10;
let nextOffset = 0;

const ICONS = {
    assistant: '<path d="M4 5.5A2.5 2.5 0 0 1 6.5 3h11A2.5 2.5 0 0 1 20 5.5v8a2.5 2.5 0 0 1-2.5 2.5H11l-4.5 4v-4H6.5A2.5 2.5 0 0 1 4 13.5z"/><path d="M8 8h8M8 11h5"/>',
    home: '<path d="m3 10 9-7 9 7v10h-6v-6H9v6H3z"/><path d="M9 20v-6h6v6"/>',
    projects: '<path d="M3 7.5A2.5 2.5 0 0 1 5.5 5H10l2 2h6.5A2.5 2.5 0 0 1 21 9.5v8a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17.5z"/>',
    files: '<path d="M5 3.5h9l5 5V20H5z"/><path d="M14 3.5V9h5M8 13h8M8 16h8"/>',
    minimize: '<path d="M5 12h14"/>',
    maximize: '<rect x="5" y="5" width="14" height="14" rx="1"/>',
    restore: '<rect x="7" y="5" width="12" height="12" rx="1"/><path d="M5 8v11h11"/>',
    close: '<path d="m6 6 12 12M18 6 6 18"/>'
};

function icon(name) {
    return `<svg aria-hidden="true" viewBox="0 0 24 24">${ICONS[name]}</svg>`;
}

function makeButton(className, label, content) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = className;
    button.setAttribute("aria-label", label);
    button.innerHTML = content;
    return button;
}

function focusWindow(win) {
    if (!win || win.hidden) return;
    zIndex += 1;
    win.style.zIndex = String(zIndex);
    document.querySelectorAll(".dock-app").forEach(button => {
        button.classList.toggle("is-active", button.dataset.app === win.dataset.app);
    });
}

function showWorkspace(index) {
    activeWorkspace = index;
    document.querySelectorAll(".workspace-button").forEach((button, buttonIndex) => {
        button.setAttribute("aria-pressed", String(buttonIndex === index));
    });
    windows.forEach(win => {
        win.hidden = Number(win.dataset.workspace) !== index;
    });
    const visible = [...windows.values()].some(win => !win.hidden);
    document.getElementById("desktopWelcome").hidden = visible;
    document.getElementById("desktopShortcuts").hidden = visible;
    updateDock();
}

function updateDock() {
    document.querySelectorAll(".dock-app").forEach(button => {
        const win = windows.get(button.dataset.app);
        button.classList.toggle("is-running", Boolean(win && !win.dataset.closed));
        button.classList.toggle("is-active", Boolean(win && !win.hidden && Number(win.style.zIndex) === zIndex));
    });
}

function setWindowWorkspace(win, workspace) {
    win.dataset.workspace = String(workspace);
    if (activeWorkspace !== workspace) showWorkspace(workspace);
}

function beginDrag(event, win) {
    if (event.button !== 0 || event.target.closest("button")) return;
    const rect = win.getBoundingClientRect();
    const startX = event.clientX;
    const startY = event.clientY;
    const originX = rect.left;
    const originY = rect.top;
    win.setPointerCapture(event.pointerId);
    focusWindow(win);
    const move = moveEvent => {
        const stage = document.getElementById("desktopStage").getBoundingClientRect();
        const maxX = Math.max(0, stage.width - Math.min(220, rect.width));
        const maxY = Math.max(0, stage.height - 46);
        const left = Math.max(0, Math.min(maxX, originX + moveEvent.clientX - startX - stage.left));
        const top = Math.max(0, Math.min(maxY, originY + moveEvent.clientY - startY - stage.top));
        win.style.left = `${left}px`;
        win.style.top = `${top}px`;
    };
    const stop = () => {
        win.removeEventListener("pointermove", move);
        win.removeEventListener("pointerup", stop);
        win.removeEventListener("pointercancel", stop);
    };
    win.addEventListener("pointermove", move);
    win.addEventListener("pointerup", stop);
    win.addEventListener("pointercancel", stop);
}

function createWindow(app) {
    const stage = document.getElementById("desktopStage");
    const win = document.createElement("section");
    win.className = "app-window";
    win.dataset.app = app.id;
    win.dataset.workspace = String(app.workspace);
    win.setAttribute("aria-label", app.label);
    const inset = stage.clientWidth <= 640 ? 20 : 48;
    const windowWidth = Math.min(850, stage.clientWidth - inset);
    const windowHeight = Math.min(620, stage.clientHeight - inset);
    const maxLeft = Math.max(10, stage.clientWidth - windowWidth - 10);
    const maxTop = Math.max(10, stage.clientHeight - windowHeight - 10);
    win.style.left = `${Math.min(48 + nextOffset, maxLeft)}px`;
    win.style.top = `${Math.min(34 + nextOffset, maxTop)}px`;
    win.style.zIndex = String(++zIndex);
    nextOffset = (nextOffset + 24) % 120;

    const titlebar = document.createElement("header");
    titlebar.className = "window-titlebar";
    titlebar.innerHTML = `<span class="app-icon">${icon(app.icon)}</span><span class="window-title">${app.label}</span>`;
    titlebar.addEventListener("pointerdown", event => beginDrag(event, win));

    const controls = document.createElement("div");
    controls.className = "window-controls";
    const minimize = makeButton("window-control", `Minimize ${app.label}`, icon("minimize"));
    minimize.addEventListener("click", () => {
        win.hidden = true;
        updateDock();
        updateDesktopSurface();
    });
    const maximize = makeButton("window-control", `Maximize ${app.label}`, icon("maximize"));
    maximize.addEventListener("click", () => {
        const maximized = win.classList.toggle("is-maximized");
        maximize.setAttribute("aria-label", `${maximized ? "Restore" : "Maximize"} ${app.label}`);
        maximize.innerHTML = icon(maximized ? "restore" : "maximize");
        focusWindow(win);
    });
    const close = makeButton("window-control close", `Close ${app.label}`, icon("close"));
    close.addEventListener("click", () => {
        win.remove();
        windows.delete(app.id);
        updateDock();
        updateDesktopSurface();
    });
    controls.append(minimize, maximize, close);
    titlebar.append(controls);

    const content = document.createElement("div");
    content.className = "window-content";
    const frame = document.createElement("iframe");
    frame.title = app.label;
    frame.src = app.href;
    frame.loading = "lazy";
    content.append(frame);
    win.append(titlebar, content);
    win.addEventListener("pointerdown", () => focusWindow(win));
    stage.querySelector(".window-layer").append(win);
    windows.set(app.id, win);
    return win;
}

function updateDesktopSurface() {
    const hasVisible = [...windows.values()].some(win => !win.hidden);
    document.getElementById("desktopWelcome").hidden = hasVisible;
    document.getElementById("desktopShortcuts").hidden = hasVisible;
}

function openApp(appId) {
    const app = APPS.find(item => item.id === appId);
    if (!app) return;
    const existing = windows.get(appId);
    const win = existing || createWindow(app);
    setWindowWorkspace(win, app.workspace);
    win.hidden = false;
    win.classList.remove("is-maximized");
    focusWindow(win);
    updateDesktopSurface();
    updateDock();
}

function renderApps() {
    const shortcuts = document.getElementById("desktopShortcuts");
    const dock = document.getElementById("desktopDock");
    APPS.forEach(app => {
        const shortcut = makeButton("desktop-shortcut", `Open ${app.label}`, `<span class="app-icon">${icon(app.icon)}</span><span class="shortcut-label">${app.label}</span>`);
        shortcut.addEventListener("click", () => openApp(app.id));
        shortcuts.append(shortcut);

        const dockButton = makeButton("dock-app", `Open ${app.label}`, `<span class="app-icon">${icon(app.icon)}</span><span class="dock-label">${app.label}</span>`);
        dockButton.dataset.app = app.id;
        dockButton.addEventListener("click", () => {
            const open = windows.get(app.id);
            if (open && !open.hidden && Number(open.style.zIndex) === zIndex) {
                open.hidden = true;
                updateDesktopSurface();
                updateDock();
            } else openApp(app.id);
        });
        dock.append(dockButton);
    });
}

function renderWorkspaces() {
    const switcher = document.getElementById("workspaceSwitcher");
    WORKSPACES.forEach((name, index) => {
        const button = makeButton("workspace-button", `Switch to ${name} workspace`, name);
        button.setAttribute("aria-pressed", String(index === activeWorkspace));
        button.addEventListener("click", () => showWorkspace(index));
        switcher.append(button);
    });
}

function updateClock() {
    const now = new Date();
    document.getElementById("desktopClock").textContent = new Intl.DateTimeFormat(undefined, { weekday: "short", hour: "numeric", minute: "2-digit" }).format(now);
}

renderApps();
renderWorkspaces();
updateClock();
window.setInterval(updateClock, 30000);
window.addEventListener("keydown", event => {
    if (event.altKey && /^[1-3]$/.test(event.key)) showWorkspace(Number(event.key) - 1);
    if (event.key === "Escape") {
        const active = [...windows.values()].find(win => !win.hidden && Number(win.style.zIndex) === zIndex);
        if (active) { active.hidden = true; updateDesktopSurface(); updateDock(); }
    }
});
