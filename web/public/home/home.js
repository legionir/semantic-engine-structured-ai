/*
|--------------------------------------------------------------------------
| Home page
|--------------------------------------------------------------------------
|
| What opens first, as three pages: Home (the widgets, the default), Chat
| (a direct chat with the model) and Projects (the console first, then
| each project, which opens the console on it). The page is in the URL
| (/?tab=chat, /?tab=projects), so it survives a reload and Back works.
| Chat and Projects load the first time they are opened. The console
| itself lives at /console; auth-gate.js loads this module once the
| browser is signed in.
*/

import { render } from "../vendor/preact.module.js";
import { installConsoleAuthTransport } from "../app/auth-transport.js";
import { api, html } from "./api.js";
import { mountWidgets } from "./widgets.js";
import { mountChat } from "./chat.js";

const TABS = ["chat", "home", "projects"];
const TITLES = { chat: "Chat", home: "Home", projects: "Projects" };
const mounted = new Set();

const projectsState = { projects: [], error: "", filter: "", loaded: false };


/* ------------------------------------------------------------ projects */

function ProjectList() {

    const query = projectsState.filter.trim().toLowerCase();
    const shown = projectsState.projects.filter(project =>
        !query || `${project.name} ${project.rootPath}`.toLowerCase().includes(query));

    return html`
        <section class="home-card home-projects" aria-labelledby="homeProjectsTitle">
            <div class="home-card-head">
                <h2 id="homeProjectsTitle" class="home-card-title">Projects</h2>
                ${projectsState.projects.length > 6 && html`
                    <input type="search" class="home-filter" placeholder="Filter projects" aria-label="Filter projects"
                        value=${projectsState.filter}
                        onInput=${event => { projectsState.filter = event.currentTarget.value; drawProjects(); }} />`}
            </div>
            <ul class="home-project-list">
                <li>
                    <a class="home-project main" href="/console">
                        <span class="home-project-name">structured-ai console</span>
                        <span class="home-project-path">Runs, plan, files, terminal and settings</span>
                    </a>
                </li>
                ${shown.map(project => html`
                    <li key=${project.id}>
                        <a class=${`home-project${project.enabled === false ? " disabled" : ""}`}
                            href=${`/console?project=${encodeURIComponent(project.id)}`} title=${project.rootPath}>
                            <span class="home-project-name">${project.name}</span>
                            <span class="home-project-path">${project.enabled === false ? "disabled · " : ""}${project.rootPath}</span>
                        </a>
                    </li>`)}
            </ul>
            ${!projectsState.loaded && html`<p class="home-muted">Loading projects…</p>`}
            ${projectsState.loaded && projectsState.projects.length === 0 && !projectsState.error && html`
                <p class="home-muted">No projects yet. Add one from the console (Projects → New project).</p>`}
            ${query && shown.length === 0 && html`<p class="home-muted">No project matches “${projectsState.filter}”.</p>`}
            ${projectsState.error && html`<p class="widget-error">${projectsState.error}</p>`}
        </section>`;
}


function drawProjects() {

    render(html`<${ProjectList} />`, document.getElementById("homeProjects"));
}


async function mountProjects() {

    drawProjects();

    try {
        const { projects } = await api("/api/projects");
        projectsState.projects = [...projects].sort((a, b) => String(a.name).localeCompare(String(b.name)));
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

    for (const name of TABS) {
        const button = document.querySelector(`.home-tab[data-tab="${name}"]`);
        const panel = document.getElementById(`homePanel${TITLES[name]}`);
        const active = name === tab;
        button?.setAttribute("aria-selected", String(active));
        button?.setAttribute("tabindex", active ? "0" : "-1");
        if (panel) panel.hidden = !active;
        if (active && focus) button?.focus();
    }

    document.body.dataset.tab = tab;
    /* plan U7: the home page's chat is the direct chat, not the console's */
    document.title = tab === "home" ? "structured-ai" : `${tab === "chat" ? "Direct chat" : TITLES[tab]} · structured-ai`;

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
        if (tab === "home") mountWidgets(document.getElementById("homeWidgets"));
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

    globalThis.addEventListener?.("popstate", () => showTab(tabFromUrl()));
}


function mountTheme(button) {

    const theme = globalThis.StructuredAiTheme;

    if (!button || !theme) return;

    const label = () => {
        const choice = theme.get();
        button.textContent = `Theme · ${choice.charAt(0).toUpperCase()}${choice.slice(1)}`;
    };

    button.addEventListener("click", () => {
        theme.cycle();
        label();
    });
    label();
}


installConsoleAuthTransport();
mountTheme(document.getElementById("homeThemeButton"));
wireTabs();
showTab(tabFromUrl());
