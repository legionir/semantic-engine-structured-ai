/*
|--------------------------------------------------------------------------
| Home page
|--------------------------------------------------------------------------
|
| What opens first: the projects (the console first, then each project,
| which opens the console on it), the widgets, and a direct chat. The
| console itself lives at /console. auth-gate.js loads this module once
| the browser is signed in.
*/

import { render } from "../vendor/preact.module.js";
import { installConsoleAuthTransport } from "../app/auth-transport.js";
import { api, html } from "./api.js";
import { mountWidgets } from "./widgets.js";
import { mountChat } from "./chat.js";


function ProjectList({ projects, error }) {

    return html`
        <ul class="home-project-list">
            <li>
                <a class="home-project main" href="/console">
                    <span class="home-project-name">structured-ai console</span>
                    <span class="home-project-path">Runs, plan, files, terminal and settings</span>
                </a>
            </li>
            ${projects.map(project => html`
                <li key=${project.id}>
                    <a class=${`home-project${project.enabled === false ? " disabled" : ""}`}
                        href=${`/console?project=${encodeURIComponent(project.id)}`} title=${project.rootPath}>
                        <span class="home-project-name">${project.name}</span>
                        <span class="home-project-path">${project.enabled === false ? "disabled · " : ""}${project.rootPath}</span>
                    </a>
                </li>`)}
        </ul>
        ${error && html`<p class="widget-error">${error}</p>`}`;
}


async function mountProjects(element) {

    render(html`<${ProjectList} projects=${[]} />`, element);

    try {
        const { projects } = await api("/api/projects");
        const sorted = [...projects].sort((a, b) => String(a.name).localeCompare(String(b.name)));
        render(html`<${ProjectList} projects=${sorted} />`, element);
    } catch (error) {
        render(html`<${ProjectList} projects=${[]} error=${error.message} />`, element);
    }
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
mountProjects(document.getElementById("homeProjects"));
mountWidgets(document.getElementById("homeWidgets"));
mountChat(document.getElementById("homeChat"));
