/*
|--------------------------------------------------------------------------
| Home page
|--------------------------------------------------------------------------
|
| What opens first, as three pages: Home (the widgets, the default), Chat
| (a direct chat with the model) and Projects. The tabs read Home · Chat
| · Projects (UI-1.1); theme and the console live in the avatar's sheet,
| and each tab keeps its scroll position across switches (U11). The page
| is in the URL (/?tab=chat, /?tab=projects), so it survives a reload and
| Back works. Chat and Projects load the first time they are opened. The
| console itself lives at /console; auth-gate.js loads this module once
| the browser is signed in.
|--------------------------------------------------------------------------
*/

import { render } from "../vendor/preact.module.js";
import { installConsoleAuthTransport } from "../app/auth-transport.js";
import { installSegmentScroll } from "../ui/segment.js";
import { createSheet, isSheetPopState } from "../ui/sheet.js";
import { icon, iconVNode } from "../ui/icon.js";
import { ago } from "./dashboard.js";
import { api, html } from "./api.js";
import { mountWidgets } from "./widgets.js";
import { mountDashboard } from "./dashboard.js";
import { mountChat } from "./chat.js";

const TABS = ["home", "chat", "projects"];
const TITLES = { home: "Home", chat: "Chat", projects: "Projects" };
const mounted = new Set();
const scrollMemory = new Map();

const projectsState = {
    projects: [],
    error: "",
    filter: "",
    filterKey: "all",
    loaded: false
};

const PROJECT_FILTERS = [
    { key: "all", label: "All" },
    { key: "busy", label: "Running" },
    { key: "attention", label: "Waiting" },
    { key: "recent", label: "Recent" }
];

/* the mockup's coloured letter avatars, picked by name so a project
   keeps its colour across visits */
const AVATAR_TONES = ["violet", "orange", "teal", "slate"];

function avatarTone(name) {

    let hash = 0;

    for (const char of String(name || "?")) hash = (hash * 31 + char.codePointAt(0)) >>> 0;

    return AVATAR_TONES[hash % AVATAR_TONES.length];
}


function countFor(filterKey) {

    if (filterKey === "all") return projectsState.projects.length;
    if (filterKey === "busy") return projectsState.projects.filter(project => project.busy === true).length;
    if (filterKey === "attention") return projectsState.projects.filter(project => (project.pendingApprovals || 0) > 0).length;

    /* "Recent": touched in the last day, whatever the active filter is */
    return projectsState.projects.filter(project => {
        const updated = Date.parse(project.updatedAt || "");

        return !Number.isNaN(updated) && Date.now() - updated < 86400000;
    }).length;
}


/* ------------------------------------------------------------ projects */

function matchesFilter(project) {

    if (projectsState.filterKey === "busy") return project.busy === true;
    if (projectsState.filterKey === "attention") return (project.pendingApprovals || 0) > 0;

    if (projectsState.filterKey === "recent") {
        const updated = Date.parse(project.updatedAt || "");

        return !Number.isNaN(updated) && Date.now() - updated < 86400000;
    }

    return true;
}


function ProjectStateBadge({ project }) {

    const pending = project.pendingApprovals || 0;

    if (project.busy) return html`<span class="home-state-badge running">Running</span>`;
    if (pending > 0) return html`<span class="home-state-badge attention">Needs approval</span>`;
    if (project.enabled === false) return html`<span class="home-state-badge">Disabled</span>`;

    return html`<span class="home-state-badge idle">Idle</span>`;
}


function ProjectList() {

    const query = projectsState.filter.trim().toLowerCase();
    const shown = projectsState.projects
        .filter(project => !query || `${project.name} ${project.rootPath} ${project.branch || ""}`
            .toLowerCase()
            .includes(query))
        .filter(matchesFilter);
    const anyQuery = query || projectsState.filterKey !== "all";

    return html`
        <section class="home-projects" aria-labelledby="homeProjectsTitle">
            <h2 id="homeProjectsTitle" class="visually-hidden">Projects</h2>
            <input type="search" class="home-search" placeholder="Search projects" aria-label="Search projects"
                value=${projectsState.filter}
                onInput=${event => { projectsState.filter = event.currentTarget.value; drawProjects(); }} />
            ${projectsState.projects.length > 0 && html`
                <div class="home-filter-chips" role="group" aria-label="Filter projects by state">
                    ${PROJECT_FILTERS.map(filter => html`
                        <button type="button" key=${filter.key}
                            class=${`s-chip${projectsState.filterKey === filter.key ? " s-chip--accent" : ""}`}
                            aria-pressed=${projectsState.filterKey === filter.key ? "true" : "false"}
                            onClick=${() => { projectsState.filterKey = filter.key; drawProjects(); }}>
                            ${filter.label} <span class="home-chip-count">${countFor(filter.key)}</span>
                        </button>`)}
                </div>`}
            <ul class="home-project-rows">
                <li>
                    <a class="home-project-row console" href="/console">
                        <span class="home-project-avatar slate" aria-hidden="true">C</span>
                        <span class="home-project-main">
                            <span class="home-project-name">structured-ai console</span>
                            <span class="home-project-sub">runs, files, terminal, settings</span>
                        </span>
                    </a>
                </li>
                ${shown.map(project => html`
                    <li key=${project.id}>
                        <a class=${`home-project-row${project.enabled === false ? " disabled" : ""}`}
                            href=${`/console?project=${encodeURIComponent(project.id)}`}>
                            <span class=${`home-project-avatar ${avatarTone(project.name)}`} aria-hidden="true">
                                ${String(project.name || "?").charAt(0).toUpperCase()}
                            </span>
                            <span class="home-project-main">
                                <span class="home-project-name-line">
                                    <span class="home-project-name">${project.name}</span>
                                    <${ProjectStateBadge} project=${project} />
                                </span>
                                <span class="home-project-sub">
                                    ${project.branch || "main"}
                                    ${project.updatedAt && html` · ${ago(project.updatedAt)}`}
                                </span>
                            </span>
                        </a>
                    </li>`)}
            </ul>
            ${!projectsState.loaded && html`<p class="home-muted">Loading projects…</p>`}
            ${projectsState.loaded && projectsState.projects.length === 0 && !projectsState.error && html`
                <p class="home-muted">No projects yet. Add one from the console (Projects → New project).</p>`}
            ${anyQuery && shown.length === 0 && html`<p class="home-muted">No project matches.</p>`}
            ${projectsState.error && html`<p class="widget-error">${projectsState.error}</p>`}
        </section>
        <a class="s-fab s-fab--labelled" href="/console" aria-label="New project" title="New project">
            ${iconVNode("plus")}
            <span>New project</span>
        </a>`;
}


function drawProjects() {

    render(html`<${ProjectList} />`, document.getElementById("homeProjects"));
}


async function mountProjects() {

    drawProjects();

    try {
        const { projects } = await api("/api/projects");
        projectsState.projects = [...projects]
            .sort((a, b) => String(b.updatedAt || "").localeCompare(String(a.updatedAt || ""))
                || String(a.name).localeCompare(String(b.name)));
    } catch (error) {
        projectsState.error = error.message;
    }

    projectsState.loaded = true;
    drawProjects();
}


/* ------------------------------------------------------------ tabs */

function tabFromUrl() {

    try {
        const tab = new URLSearchParams(globalThis.location.search).get("tab");
        return TABS.includes(tab) ? tab : "home";
    } catch {
        return "home";
    }
}


function showTab(tab, { push = false, focus = false } = {}) {

    const previous = document.body.dataset.tab;

    if (previous && previous !== tab) {
        const before = document.getElementById(`homePanel${TITLES[previous]}`);
        if (before) scrollMemory.set(previous, before.scrollTop);
    }

    for (const name of TABS) {
        const button = document.querySelector(`.home-tab[data-tab="${name}"]`);
        const panel = document.getElementById(`homePanel${TITLES[name]}`);
        const active = name === tab;
        button?.setAttribute("aria-selected", String(active));
        button?.setAttribute("tabindex", active ? "0" : "-1");
        if (panel) panel.hidden = !active;
        if (active && focus) button?.focus();
    }

    /* U11: every tab comes back exactly where it was left */
    const panel = document.getElementById(`homePanel${TITLES[tab]}`);
    if (panel) panel.scrollTop = scrollMemory.get(tab) || 0;

    document.body.dataset.tab = tab;
    /* plan U7: the home page's chat is the direct chat, not the console's */
    document.title = tab === "home" ? "structured-ai" : `${TITLES[tab]} · structured-ai`;

    if (push) {
        try {
            const url = tab === "home" ? "/" : `/?tab=${tab}`;
            globalThis.history.pushState({ tab }, "", url);
        } catch {
            /* tests */
        }
    }

    if (!mounted.has(tab)) {
        mounted.add(tab);
        if (tab === "home") {
            mountDashboard(document.getElementById("homeDashboard"), {
                onShowTab: name => showTab(name, { push: true, focus: true })
            });
            mountWidgets(document.getElementById("homeWidgets"));
        }
        if (tab === "chat") mountChat(document.getElementById("homeChat"));
        if (tab === "projects") mountProjects();
    }

    /* a keyboard user lands in the message box; a phone does not pop its keyboard */
    if (tab === "chat" && !globalThis.matchMedia?.("(pointer: coarse)")?.matches) {
        globalThis.requestAnimationFrame?.(() => document.querySelector("#homeChat .chat-input")?.focus({ preventScroll: true }));
    }
}


function wireTabs() {

    const list = document.getElementById("homeTabs");

    list?.addEventListener("click", event => {
        const button = event.target.closest?.(".home-tab");
        if (button && button.getAttribute("aria-selected") !== "true") showTab(button.dataset.tab, { push: true });
    });

    /* arrow keys move between tabs, as a tablist does */
    list?.addEventListener("keydown", event => {
        const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
        if (!step) return;
        event.preventDefault();
        const current = TABS.indexOf(document.body.dataset.tab || "home");
        showTab(TABS[(current + step + TABS.length) % TABS.length], { push: true, focus: true });
    });

    /* a sheet opening or closing is not a tab change: no scroll reset */
    globalThis.addEventListener?.("popstate", event => {
        if (isSheetPopState(event)) return;
        showTab(tabFromUrl());
    });
}


/* ------------------------------------------------------------ avatar sheet */

function openMenu(trigger) {

    const theme = globalThis.StructuredAiTheme;
    const menu = document.createElement("div");
    menu.className = "home-menu";

    if (theme) {

        const themeRow = document.createElement("button");
        themeRow.type = "button";
        themeRow.className = "s-row";

        const themeLeading = document.createElement("span");
        themeLeading.className = "s-row-leading";
        themeLeading.append(icon("sliders"));
        themeRow.append(themeLeading);

        const themeMain = document.createElement("span");
        themeMain.className = "s-row-main";
        const themeLabel = document.createElement("span");
        themeLabel.className = "s-row-title";
        themeLabel.textContent = `Theme · ${theme.get()}`;
        themeMain.append(themeLabel);
        themeRow.append(themeMain);

        themeRow.addEventListener("click", () => {
            theme.cycle();
            themeLabel.textContent = `Theme · ${theme.get()}`;
        });

        menu.append(themeRow);
    }

    const consoleRow = document.createElement("a");
    consoleRow.className = "s-row";
    consoleRow.href = "/console";

    const consoleLeading = document.createElement("span");
    consoleLeading.className = "s-row-leading";
    consoleLeading.append(icon("terminal"));
    consoleRow.append(consoleLeading);

    const consoleMain = document.createElement("span");
    consoleMain.className = "s-row-main";
    const consoleTitle = document.createElement("span");
    consoleTitle.className = "s-row-title";
    consoleTitle.textContent = "Open console";
    consoleMain.append(consoleTitle);
    consoleRow.append(consoleMain);

    const consoleTrailing = document.createElement("span");
    consoleTrailing.className = "s-row-trailing";
    consoleTrailing.append(icon("chevron"));
    consoleRow.append(consoleTrailing);

    menu.append(consoleRow);

    const desktopRow = consoleRow.cloneNode(true);
    desktopRow.href = "/desktop.html";
    desktopRow.querySelector(".s-row-title").textContent = "Desktop preview";
    menu.append(desktopRow);

    createSheet({ title: "Menu", content: menu, trigger, label: "Menu" }).open();
}


function wireMenu() {

    document.getElementById("homeAvatar")?.addEventListener("click", event => {
        openMenu(event.currentTarget);
    });
}


installConsoleAuthTransport();
installSegmentScroll();
wireTabs();
wireMenu();
showTab(tabFromUrl());
