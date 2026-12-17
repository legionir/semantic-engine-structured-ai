import { apiFetch } from "../app/auth-transport.js";
import { openWindow, restoreWindows, ownerSnapshot, applyOwnerSnapshot, addShortcut } from "./windows.js";
import { installOwnerDesktop } from "./owner-desktop.js";
import { OS } from "./sdk.js";
import { projectPane } from "./project.js";
import { notesPane } from "./notes.js";
import { widgetsPane } from "./widgets.js";
import { notificationsPane } from "./notifications.js";
import { systemPane } from "./system.js";
import { terminalPane } from "./terminal.js";

const byId = id => document.getElementById(id);
const status = byId("os-status");
const shortcutStatus = byId("os-shortcut-status");
const pendingProjectPins = new Set();
const query = byId("os-search");
const builtIns = [
    { id: "built-in:welcome", title: "Getting started", description: "The desktop previews a new way to open more than one workspace. Start with a project or open the existing console.", link: "/", action: "Back to Home" },
    { id: "built-in:console", title: "Console", description: "Chat, files, terminal, and settings remain in the existing console. This preview does not change permissions or start any process.", link: "/console", action: "Open console" },
    { id: "built-in:widgets", title: "Widgets" },
    { id: "built-in:notifications", title: "Notifications" },
    { id: "built-in:system", title: "System" },
    { id: "built-in:terminal", title: "Terminal" }
];
let projects = [];
let notesEnabled = false;
let cards = [];
let nextOffset = 0;
let cardRequest;
let cardDelay;
let cardQuery = "";
let catalogAvailable = null;
const moreCards = byId("os-more-cards");
const theme = globalThis.StructuredAiTheme;
const quickTheme = byId("os-theme");
if (theme) {
    const updateThemeLabel = () => { quickTheme.setAttribute("aria-label", `Theme: ${theme.get()}. Change theme`); };
    quickTheme.addEventListener("click", () => { theme.cycle(); updateThemeLabel(); });
    updateThemeLabel();
} else quickTheme.hidden = true;

function projectEntry(project) {
    return { id: `project:${project.id}`, title: project.name || project.id, projectId: project.id,
        branch: typeof project.branch === "string" ? project.branch.slice(0, 100) : null };
}

function cardEntry({ id, name, body, status, kind, section }) {
    return { id: `card:${id}`, title: name, description: body, section: kind === "widget" ? section : null, disabled: status !== "installed", reason:
        ({ disabled: "disabled", "access-required": "access required", "service-unavailable": "service unavailable" })[status] };
}

function windowEntry(entry) {
    const cardId = entry.id.startsWith("card:") ? entry.id.slice(5) : null;
    const lookup = entry.projectId ? async () => {
        const response = await apiFetch(`/api/projects/${encodeURIComponent(entry.projectId)}`, {
            cache: "no-store", credentials: "same-origin", signal: AbortSignal.timeout(8000)
        });
        if ([401, 403, 404].includes(response.status)) return null;
        if (!response.ok) throw new Error("Project unavailable");
        const { project } = await response.json();
        return project?.id === entry.projectId ? windowEntry(projectEntry(project)) : null;
    } : cardId ? async () => {
        const current = (await OS.app.cards(0, cardId)).cards.find(row => row.id === cardId);
        return current?.status === "installed" ? windowEntry(cardEntry(current)) : null;
    } : null;
    function unavailable() {
        if (entry.projectId) projects = projects.filter(row => row.id !== entry.id);
        if (cardId) cards = cards.filter(row => row.id !== entry.id);
        render();
    }
    return { ...entry, lookup, unavailable, render: pane => contents(entry, pane) };
}

async function loadProjects() {
    try {
        const response = await apiFetch("/api/projects", { cache: "no-store", credentials: "same-origin", signal: AbortSignal.timeout(8000) });
        if (!response.ok) throw new Error("Project list unavailable");
        const payload = await response.json();
        projects = payload.projects.map(projectEntry);
        status.textContent = projects.length ? "" : "No projects are available for this session.";
        render();
    } catch {
        status.textContent = "Projects couldn’t load. Reload to try again, or open the console.";
    }
    return projects;
}
const projectsReady = loadProjects();

function contents(app, pane) {
    if (app.id === "built-in:terminal") return terminalPane(pane, projectsReady);
    if (app.id === "built-in:system") return systemPane(pane);
    if (app.id === "built-in:notifications") return notificationsPane(pane, projectsReady, packageId => { query.value = packageId; filterLauncher(); query.focus(); });
    if (app.id === "built-in:widgets") return widgetsPane(pane);
    if (app.id === "built-in:notes") return notesPane(pane);
    if (app.projectId) return projectPane(pane, app);
    const description = document.createElement("p");
    description.textContent = app.description;
    pane.append(description);
    if (app.section) {
        const section = document.createElement("p");
        section.textContent = `Widget section: ${app.section}`;
        pane.append(section);
    }
    if (!app.link) return;
    const link = document.createElement("a");
    link.href = app.link;
    link.textContent = app.action;
    pane.append(link);
}

function projectButtons(app, launch) {
    const row = document.createElement("div");
    row.className = "os-project-row";
    launch.classList.add("os-project-open");
    const pin = document.createElement("button");
    pin.type = "button";
    pin.className = "os-project-pin";
    pin.textContent = "Pin";
    pin.setAttribute("aria-label", `Pin project ${app.title}`);
    pin.dataset.projectPin = app.id;
    pin.setAttribute("aria-disabled", String(pendingProjectPins.has(app.id)));
    pin.addEventListener("click", async () => {
        if (pendingProjectPins.has(app.id)) return;
        pendingProjectPins.add(app.id);
        pin.setAttribute("aria-disabled", "true");
        shortcutStatus.textContent = "Checking project…";
        const entry = windowEntry(app);
        try {
            const fresh = await entry.lookup();
            if (!fresh) {
                const focused = document.activeElement === pin;
                entry.unavailable();
                if (focused) query.focus();
                shortcutStatus.textContent = "This project is no longer available in this session. Nothing was pinned.";
            } else addShortcut(fresh, launch);
        } catch {
            shortcutStatus.textContent = "Couldn’t verify this project. Try again.";
        } finally {
            pendingProjectPins.delete(app.id);
            for (const current of byId("os-projects").querySelectorAll(".os-project-pin")) {
                if (current.dataset.projectPin === app.id) current.setAttribute("aria-disabled", "false");
            }
        }
    });
    row.append(launch, pin);
    return row;
}

function render() {
    const filter = query.value.trim().toLowerCase();
    for (const [target, apps] of [[byId("os-apps"), notesEnabled ? [...builtIns, { id: "built-in:notes", title: "Notes" }] : builtIns], [byId("os-cards"), cards], [byId("os-projects"), projects]]) {
        const buttons = apps.filter(app => target === byId("os-cards") || app.title.toLowerCase().includes(filter)).map(app => {
            const entry = document.createElement("button");
            entry.type = "button";
            entry.textContent = app.reason ? `${app.title} (${app.reason})` : app.title;
            entry.disabled = app.disabled === true;
            entry.addEventListener("click", () => openWindow(windowEntry(app), entry));
            return app.projectId ? projectButtons(app, entry) : entry;
        });
        target.replaceChildren(...buttons);
    }
}

async function loadCards() {
    if (nextOffset === null || cardRequest) return;
    const current = new AbortController();
    cardRequest = current;
    moreCards.disabled = true;
    const cardStatus = byId("os-card-status");
    try {
        const page = await OS.app.cards(nextOffset, cardQuery, current.signal);
        if (cardRequest !== current) return;
        notesEnabled = page.notesEnabled === true;
        catalogAvailable = page.catalogAvailable !== false;
        const entries = new Map(cards.map(item => [item.id, item]));
        for (const row of page.cards) {
            const entry = cardEntry(row);
            entries.set(entry.id, entry);
        }
        cards = [...entries.values()];
        nextOffset = page.nextOffset;
        byId("os-catalog").hidden = !catalogAvailable || (!cardQuery && !cards.length && nextOffset === null);
        moreCards.hidden = nextOffset === null;
        moreCards.textContent = "Load more cards";
        cardStatus.textContent = cardQuery && !cards.length && catalogAvailable ? "No installed cards or widgets match." : "";
        render();
    } catch {
        if (cardRequest !== current) return;
        byId("os-catalog").hidden = false;
        cardStatus.textContent = "Installed cards couldn’t load.";
        moreCards.textContent = "Retry loading cards";
        moreCards.hidden = false;
    } finally {
        if (cardRequest === current) {
            cardRequest = null;
            moreCards.disabled = false;
        }
    }
}

function filterLauncher() {
    const term = query.value.trim().slice(0, 100);
    if (term !== cardQuery && catalogAvailable !== false) {
        cardQuery = term;
        cardRequest?.abort();
        cardRequest = null;
        cards = [];
        nextOffset = 0;
        moreCards.hidden = true;
        byId("os-card-status").textContent = "Searching installed cards and widgets…";
        clearTimeout(cardDelay);
        cardDelay = setTimeout(loadCards, 180);
    }
    render();
}
moreCards.addEventListener("click", loadCards);
loadCards();
query.addEventListener("input", filterLauncher);
render();
restoreWindows(builtIns.map(windowEntry));
installOwnerDesktop({
    readLayout: ownerSnapshot,
    restoreLayout(layout, targets) {
        const valid = [...builtIns, ...targets.projects.map(projectEntry), ...targets.cards.map(cardEntry)];
        return applyOwnerSnapshot(layout, new Map(valid.map(entry => [entry.id, windowEntry(entry)])), id => {
            if (id.startsWith("project:")) return windowEntry({ id, projectId: id.slice(8), title: `Unavailable project (${id.slice(8)})` });
            if (id.startsWith("card:")) return windowEntry({ id, title: `Unavailable card (${id.slice(5)})` });
            return null;
        });
    }
});
