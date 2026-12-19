import { apiFetch } from "../app/auth-transport.js";
import { openWindow, restoreWindows, ownerSnapshot, applyOwnerSnapshot, addShortcut, reflectLauncherSelection } from "./windows.js";
import { installAppearance } from "./appearance.js";
import { installOwnerDesktop } from "./owner-desktop.js";
import { launcherIcon } from "./launcher-icon.js";
import { OS } from "./sdk.js";
import { projectPane, projectActivityPane } from "./project.js";
import { notesPane } from "./notes.js";
import { widgetsPane } from "./widgets.js";
import { notificationsPane } from "./notifications.js";
import { systemPane } from "./system.js";
import { terminalPane } from "./terminal.js";
import { fileManagerApp, fileManagerPane } from "./file-manager.js";
import { packageFilesApp, packageFilesPane } from "./package-files.js";

const byId = id => document.getElementById(id);
const appearance = installAppearance();
const status = byId("os-status");
const shortcutStatus = byId("os-shortcut-status");
const pendingProjectPins = new Set();
const activityPrefix = "resource:project-activity:";
const pendingCards = new Set();
const query = byId("os-search");
const notesApp = Object.freeze({ id: "built-in:notes", title: "Notes", preferredHeight: 410 });
const builtIns = [
    { id: "built-in:welcome", title: "Getting started", description: "The desktop previews a new way to open more than one workspace. Start with a project or open the existing console.", link: "/", action: "Back to Home" },
    { id: "built-in:console", title: "Console", description: "Chat, files, terminal, and settings remain in the existing console. This preview does not change permissions or start any process.", link: "/console", action: "Open console" },
    { id: "built-in:widgets", title: "Widgets", preferredHeight: 410 },
    { id: "built-in:notifications", title: "Notifications", preferredHeight: 410 },
    { id: "built-in:system", title: "System", preferredHeight: 550 },
    { id: "built-in:terminal", title: "Terminal", preferredHeight: 500 },
    fileManagerApp,
    packageFilesApp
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
    quickTheme.addEventListener("click", () => theme.cycle());
    document.addEventListener("themechange", updateThemeLabel);
    updateThemeLabel();
} else quickTheme.hidden = true;

function projectEntry(project) {
    return { id: `project:${project.id}`, title: project.name || project.id, projectId: project.id, preferredHeight: 410,
        branch: typeof project.branch === "string" ? project.branch.slice(0, 100) : null };
}

function activityEntry(project) {
    return { id: `${activityPrefix}${project.projectId}`, title: `${project.title} activity`, activityProjectId: project.projectId, preferredHeight: 410 };
}

const cardReasons = new Map([["disabled", "disabled"], ["access-required", "access required"],
    ["service-unavailable", "service unavailable"]]);

function cardEntry(row) {
    if (!row || typeof row.id !== "string" || !/^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/.test(row.id) || row.id.length > 100 ||
        typeof row.name !== "string" || row.name.length > 240) return null;
    const { id, name, body, status, kind, section } = row;
    const ready = status === "installed" && (kind === undefined || kind === "widget") && typeof body === "string" && body.length <= 4000;
    return { id: `card:${id}`, title: name.trim() ? name : id, description: ready ? body : null,
        section: ready && kind === "widget" && typeof section === "string" ? section : null,
        disabled: !ready, reason: ready ? null : (cardReasons.get(status) || "incompatible with Desktop") };
}

async function currentCard(id) {
    const { cards } = await OS.app.cards(0, id);
    return cardEntry(cards.find(row => row?.id === id));
}

function windowEntry(entry) {
    const cardId = entry.id.startsWith("card:") ? entry.id.slice(5) : null;
    const projectId = entry.projectId ?? entry.activityProjectId;
    const lookup = projectId ? async () => {
        const response = await apiFetch(`/api/projects/${encodeURIComponent(projectId)}`, {
            cache: "no-store", credentials: "same-origin", signal: AbortSignal.timeout(8000)
        });
        if ([401, 403, 404].includes(response.status)) return null;
        if (!response.ok) throw new Error("Project unavailable");
        const { project } = await response.json();
        if (project?.id !== projectId) return null;
        const current = projectEntry(project);
        return windowEntry(entry.activityProjectId ? activityEntry(current) : current);
    } : cardId ? async () => {
        const current = await currentCard(cardId);
        return current && !current.disabled ? windowEntry(current) : null;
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
    if (app.id === packageFilesApp.id) return packageFilesPane(pane);
    if (app.id === fileManagerApp.id) return fileManagerPane(pane, projectsReady, trigger => openWindow(windowEntry(notesApp), trigger));
    if (app.id === "built-in:terminal") return terminalPane(pane, projectsReady);
    if (app.id === "built-in:system") return systemPane(pane);
    if (app.id === "built-in:notifications") return notificationsPane(pane, projectsReady, {
        findPackage(packageId) { query.value = packageId; filterLauncher(); query.focus(); },
        openSystem(trigger) { openWindow(windowEntry(builtIns.find(item => item.id === "built-in:system")), trigger); }
    });
    if (app.id === "built-in:widgets") return widgetsPane(pane);
    if (app.id === "built-in:notes") return notesPane(pane);
    if (app.activityProjectId) return projectActivityPane(pane, app.activityProjectId);
    if (app.projectId) {
        const controller = projectPane(pane, app, button => pinActivity(app, button));
        appearance.project(pane, app);
        return controller;
    }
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

async function pinActivity(project, button) {
    if (button.disabled) return;
    button.disabled = true;
    shortcutStatus.textContent = "Checking activity shortcut…";
    try {
        const fresh = await windowEntry(activityEntry(project)).lookup();
        if (!button.isConnected) return;
        if (fresh) addShortcut(fresh, button);
        else shortcutStatus.textContent = "This project activity is no longer available. Nothing was pinned.";
    } catch {
        if (button.isConnected) shortcutStatus.textContent = "Couldn’t verify this activity shortcut. Try again.";
    } finally { button.disabled = false; }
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

async function launchCard(app, trigger) {
    if (pendingCards.has(app.id) || app.disabled) return;
    const startedQuery = cardQuery;
    const notice = byId("os-card-status");
    pendingCards.add(app.id);
    trigger.setAttribute("aria-disabled", "true");
    notice.textContent = "Checking this card…";
    try {
        const fresh = await currentCard(app.id.slice(5));
        if (cardQuery !== startedQuery) return;
        if (!fresh || fresh.disabled) {
            const focused = document.activeElement === trigger;
            cards = fresh ? cards.map(item => item.id === app.id ? fresh : item) : cards.filter(item => item.id !== app.id);
            notice.textContent = fresh ? `This card cannot open: ${fresh.reason}.` : "This card is no longer available to this session.";
            render();
            if (focused) query.focus();
            return;
        }
        notice.textContent = "";
        openWindow(windowEntry(fresh), trigger);
    } catch {
        if (cardQuery === startedQuery) notice.textContent = "Couldn’t verify this card. Try again.";
    } finally {
        pendingCards.delete(app.id);
        for (const button of byId("os-cards").querySelectorAll("[data-card-id]")) {
            if (button.dataset.cardId === app.id) button.removeAttribute("aria-disabled");
        }
    }
}

function matchesLauncher(entry, filter) {
    const id = entry.id.toLowerCase();
    return entry.title.toLowerCase().includes(filter) || (filter.includes(":") ? id : id.split(":").at(-1)).includes(filter);
}

function render() {
    const filter = query.value.trim().toLowerCase();
    for (const [target, apps] of [[byId("os-apps"), notesEnabled ? [...builtIns, notesApp] : builtIns], [byId("os-cards"), cards], [byId("os-projects"), projects]]) {
        const buttons = apps.filter(app => target === byId("os-cards") || matchesLauncher(app, filter)).map(app => {
            const entry = document.createElement("button");
            entry.type = "button";
            entry.className = "os-launch-entry";
            entry.dataset.launchId = app.id;
            entry.append(launcherIcon(app), app.reason ? `${app.title} (${app.reason})` : app.title);
            entry.disabled = app.disabled === true;
            if (target === byId("os-apps")) entry.dataset.builtIn = app.id;
            if (target === byId("os-cards")) {
                entry.dataset.cardId = app.id;
                if (pendingCards.has(app.id)) entry.setAttribute("aria-disabled", "true");
                entry.addEventListener("click", () => launchCard(app, entry));
            } else entry.addEventListener("click", () => openWindow(windowEntry(app), entry));
            return app.projectId ? projectButtons(app, entry) : entry;
        });
        target.replaceChildren(...buttons);
    }
    reflectLauncherSelection();
}

async function loadCards() {
    if (nextOffset === null || cardRequest) return;
    const current = new AbortController();
    cardRequest = current;
    const recoveringFocus = document.activeElement === moreCards && moreCards.dataset.retry === "true";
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
            if (entry) entries.set(entry.id, entry);
        }
        cards = [...entries.values()];
        nextOffset = page.nextOffset;
        byId("os-catalog").hidden = !catalogAvailable || (!cardQuery && !cards.length && nextOffset === null);
        moreCards.hidden = nextOffset === null;
        moreCards.textContent = "Load more cards";
        delete moreCards.dataset.retry;
        cardStatus.textContent = cardQuery && !cards.length && catalogAvailable ? "No installed cards or widgets match." : "";
        render();
    } catch {
        if (cardRequest !== current) return;
        byId("os-catalog").hidden = false;
        cardStatus.textContent = "Installed cards couldn’t load.";
        moreCards.textContent = "Retry loading cards";
        moreCards.dataset.retry = "true";
        moreCards.hidden = false;
    } finally {
        if (cardRequest === current) {
            cardRequest = null;
            moreCards.disabled = false;
            if (recoveringFocus && [document.body, moreCards].includes(document.activeElement)) {
                const target = moreCards.hidden ? byId("os-cards").querySelector("button:not([disabled])") || query : moreCards;
                target.focus();
            }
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
        const scopedProjects = targets.projects.map(projectEntry);
        const valid = [...builtIns, ...scopedProjects, ...scopedProjects.map(activityEntry), ...targets.cards.map(cardEntry).filter(card => card && !card.disabled)];
        return applyOwnerSnapshot(layout, new Map(valid.map(entry => [entry.id, windowEntry(entry)])), id => {
            if (id.startsWith("project:")) return windowEntry({ id, projectId: id.slice(8), title: `Unavailable project (${id.slice(8)})` });
            if (id.startsWith(activityPrefix)) {
                const activityProjectId = id.slice(activityPrefix.length);
                return windowEntry({ id, activityProjectId, title: `Unavailable activity (${activityProjectId})` });
            }
            if (id.startsWith("card:")) return windowEntry({ id, title: `Unavailable card (${id.slice(5)})` });
            return null;
        });
    }
});
