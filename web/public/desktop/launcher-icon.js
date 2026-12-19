import { ICONS } from "../vendor/icons.js";

const namespace = "http://www.w3.org/2000/svg";
const builtIns = new Map(Object.entries({ welcome: "home", console: "terminal", widgets: "layers", notifications: "bell",
    system: "settings", terminal: "terminal", notes: "edit", files: "folder", "package-files": "file" }));

export function launcherIcon({ id, projectId }) {
    const key = projectId ? "folder" : id.startsWith("built-in:") ? builtIns.get(id.slice("built-in:".length)) : "layers";
    const svg = document.createElementNS(namespace, "svg");
    svg.setAttribute("class", "os-launch-icon");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    const path = document.createElementNS(namespace, "path");
    path.setAttribute("d", ICONS[key] || ICONS.file);
    svg.append(path);
    return svg;
}
