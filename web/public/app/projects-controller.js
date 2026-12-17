/*
|--------------------------------------------------------------------------
| Projects
|--------------------------------------------------------------------------
|
| The visible project: switching it (which reconnects the stream), the
| project switcher label, the gateway health chip, the route on load and on
| back/forward, and the project dashboard.
*/

import { state, touch } from "./store.js";
import { bind, mount } from "./dom.js";
import { DashboardBody, dashboardHeading, dashboardTab, DashboardTabs } from "./project-view.js";
import { el, failureText, resetProjectView } from "./console-core.js";
import { connect } from "./stream-controller.js";
import { navigateConsole, parseProjectRoute, projectById, readStoredProjectId, writeStoredProjectId } from "./project-routing.js";
import { apiFetch } from "./auth-transport.js";
import { enterProject, leaveProject } from "./project-switch.js";


function projectLabel() {

    if (state.taskScopeMode === "multiple" && state.taskProjectIds.length > 1) {
        return `Multiple projects · ${state.taskProjectIds.length}`;
    }

    const project = projectById(state.currentProjectId);
    return project ? (project.name || project.id) : "default";
}


function paintGatewayHealth() {

    const chip = el("gatewayHealth");

    if (!chip) return;

    /* S2-4 / B4: the chip is the server's health; the browser's link to
       the server is its own state. Lost, the chip keeps the last known
       health, dimmed, and the banner below the header says reconnecting. */
    chip.classList.toggle("link-down", Boolean(state.reconnecting));

    const health = state.gatewayHealth;
    const status = health ? health.status || health.gateway?.status || "unknown" : null;

    chip.title = state.reconnecting
        ? `Lost the connection to the server; reconnecting…${status ? ` Last known health: ${status}.` : ""}`
        : "Server health; this browser is connected";

    /* until the first answer the chip keeps the page's placeholder */
    if (!health) return;

    const tone = status === "ok" ? "health-ok" : status === "down" ? "health-down" : "health-degraded";

    chip.textContent = status;
    chip.classList.remove("health-ok", "health-degraded", "health-down");
    chip.classList.add(tone);
    chip.href = state.currentProjectId
        ? `/projects/${encodeURIComponent(state.currentProjectId)}?tab=overview`
        : "/api/health";
}


/* the calm "Reconnecting…" line under the header, once a drop has lasted */
function paintConnectionBanner() {

    const banner = el("connectionBanner");

    if (!banner) return;

    const show = Boolean(state.reconnecting && state.reconnectBanner);

    if (banner.hidden === show) banner.hidden = !show;
}


/*
| The project bar's label and the health chip follow the store: the label
| whenever the projects, the visible project or the task scope change, the
| chip (whose link names the visible project) on health and project changes.
*/
export function bindProjectHeader() {

    bind(["projects"], () => {
        const label = el("activeProjectName");
        const text = projectLabel();
        if (label && label.textContent !== text) label.textContent = text;
    });

    bind(["header", "projects"], paintGatewayHealth);
    bind(["header"], paintConnectionBanner);
}


export async function loadProjects() {

    if (state.projects.length === 0) {
        state.projectsLoading = true;
        touch("projects");
    }

    try {

        const response = await apiFetch("/api/projects");

        if (!response.ok) {
            return;
        }

        const payload = await response.json();
        state.projects = payload.projects || [];

    } catch {
        /* keep existing projects list when offline or during transient errors */
    } finally {
        state.projectsLoading = false;
    }

    touch("projects");
}


export function setCurrentProject(projectId, options = {}) {

    const next = projectId || null;

    if (state.currentProjectId === next && !options.force) {

        if (options.dashboard) {
            openProjectDashboard(next, options.tab || "overview");
        }

        return;
    }

    /* what the operator was doing here is kept for when they come back */
    leaveProject(state.currentProjectId);

    state.projectNavigation++;
    state.historyModal?.close("project-changed");
    state.sessions = [];
    state.planReady = null;
    state.currentRunId = null;
    state.currentProjectId = next;
    writeStoredProjectId(next);
    touch("projects");

    if (!options.skipNavigate) {
        navigateConsole(next, options.dashboard ? (options.tab || "overview") : null, options.replace);
    }

    /* Drop the previous project's live cards so B cannot linger in A
       while the new stream snapshot is in flight. */
    resetProjectView();
    enterProject(next);

    connect();

    if (options.dashboard && next) {
        openProjectDashboard(next, options.tab || "overview");
    } else if (!options.keepDashboard) {
        closeProjectDashboard();
    }
}


export function closeProjectDashboard() {

    state.dashboard.open = false;
    state.dashboard.request++;
    touch("dashboard");
}


/*
| Loads what the dashboard shows for one project and tab. Each load takes
| a token; a response for a tab or project the operator already left is
| dropped instead of overwriting the one on screen.
*/
async function loadDashboard() {

    const dashboard = state.dashboard;
    const request = ++dashboard.request;
    const projectId = dashboard.projectId;
    const base = `/api/projects/${encodeURIComponent(projectId)}`;

    dashboard.loading = true;
    touch("dashboard");

    const read = async url => {
        try {
            const response = await apiFetch(url);
            return response.ok ? await response.json() : null;
        } catch {
            return null;
        }
    };

    const [project, projectState, metrics, health, sessions] = await Promise.all([
        read(base),
        read(`${base}/state`),
        read(`${base}/metrics`),
        read(`${base}/health`),
        read(`${base}/sessions`)
    ]);

    if (request !== state.dashboard.request || projectId !== state.dashboard.projectId) {
        return;
    }

    dashboard.loading = false;
    dashboard.data = {
        record: project?.project || projectById(projectId),
        projectState,
        metrics,
        health,
        sessions: Array.isArray(sessions?.sessions) ? sessions.sessions : []
    };

    touch("dashboard");
}


async function saveDashboardSettings(changes) {

    const dashboard = state.dashboard;
    const projectId = dashboard.projectId;

    dashboard.saving = true;
    dashboard.saveMessage = "";
    touch("dashboard");

    let failure = null;

    try {
        const response = await apiFetch(`/api/projects/${encodeURIComponent(projectId)}`, {
            method: "PATCH",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ name: String(changes.name || "").trim(), enabled: Boolean(changes.enabled) })
        });
        if (!response.ok) {
            failure = await failureText(response, "Not saved");
        }
    } catch (error) {
        failure = `Not saved: ${error.message || "network error"}`;
    }

    if (projectId !== state.dashboard.projectId) {
        return;
    }

    dashboard.saving = false;
    dashboard.saveMessage = failure || "Saved.";
    touch("dashboard");

    if (!failure) {
        await loadProjects();
        await loadDashboard();
    }
}


export function openProjectDashboard(projectId, tab) {

    if (!projectId) {
        return;
    }

    const sameProject = state.dashboard.projectId === projectId;

    Object.assign(state.dashboard, {
        open: true,
        projectId,
        tab: dashboardTab(tab),
        data: sameProject ? state.dashboard.data : null,
        saveMessage: ""
    });

    setCurrentProject(projectId, { skipNavigate: true, keepDashboard: true });
    navigateConsole(projectId, state.dashboard.tab, false);

    loadDashboard();
}


export function mountDashboard() {

    mount(el("dashboardTabs"), () => DashboardTabs({
        dashboard: state.dashboard,
        onTab: tab => openProjectDashboard(state.dashboard.projectId, tab)
    }), ["dashboard"]);

    mount(el("dashboardBody"), () => DashboardBody({
        dashboard: state.dashboard,
        plan: state.plan,
        currentProjectId: state.currentProjectId,
        onSave: saveDashboardSettings
    }), ["dashboard", "plan"]);

    bind(["dashboard"], () => {

        const dashboard = state.dashboard;
        const dash = el("projectDashboard");
        const main = el("consoleMain");

        if (dash) dash.hidden = !dashboard.open;
        if (main) main.hidden = dashboard.open;

        if (dashboard.open) {
            const heading = dashboardHeading(dashboard, projectById(dashboard.projectId));
            const title = el("dashboardTitle");
            const subtitle = el("dashboardSubtitle");
            if (title) title.textContent = heading.title;
            if (subtitle) subtitle.textContent = heading.subtitle;
        }
    });
}


/*
| Before the first connect: the page opened on a project subscribes to that
| project's stream straight away. It used to open the default workspace's
| first and switch once the project list arrived, so the project's page
| showed the default conversation for a moment.
*/
export function primeProjectFromRoute() {

    const route = parseProjectRoute();
    const projectId = route.projectId || readStoredProjectId() || null;

    if (projectId) {
        state.currentProjectId = projectId;
    }
}


export function applyProjectRoute(fromPop) {

    const route = parseProjectRoute();
    const stored = readStoredProjectId();
    const projectId = route.projectId || stored || null;

    /* the project remembered from last time was deleted: the workspace */
    if (!route.projectId && stored && state.projects.length > 0 && !projectById(stored)) {
        setCurrentProject(null, { force: true, replace: true });
        return;
    }

    if (projectId) {
        state.taskScopeMode = "current";
        state.taskProjectIds = [];
        touch("projects");
    }

    if (route.dashboard && projectId) {

        /* primed already on load; Back/Forward always reloads */
        setCurrentProject(projectId, {
            force: Boolean(fromPop),
            dashboard: true,
            tab: route.tab,
            skipNavigate: true,
            replace: !fromPop
        });
        return;
    }

    if (projectId) {
        setCurrentProject(projectId, { force: Boolean(fromPop), skipNavigate: true, replace: true });
    }
}
