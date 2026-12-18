import { apiFetch } from "../app/auth-transport.js";
import { coreResourcePane } from "./core-resources.js";
import { validationPane } from "./validation.js";

const statusLabel = new Map([["ok", "OK"], ["degraded", "Degraded"], ["down", "Unavailable"]]);
const provenance = new Map([["default", "System default"], ["environment", "Environment"], ["override", "Console override"]]);
const mib = bytes => `${(bytes / 1024 ** 2).toFixed(1)} MiB`;

function detailsPane(pane) {
    const details = document.createElement("details");
    details.className = "os-system-details";
    const heading = document.createElement("summary");
    heading.textContent = "Global settings and Core process";
    const result = document.createElement("p");
    result.setAttribute("role", "status");
    const rows = document.createElement("ul");
    const refresh = document.createElement("button");
    refresh.type = "button";
    refresh.textContent = "Refresh Core snapshot";
    refresh.hidden = true;
    details.append(heading, result, rows, refresh);
    pane.append(details);
    async function load() {
        if (!details.open || refresh.disabled) return;
        refresh.disabled = true;
        rows.replaceChildren();
        result.textContent = "Loading Core snapshot…";
        try {
            const response = await apiFetch("/api/agent-os/v1/system", { cache: "no-store", credentials: "same-origin", signal: AbortSignal.timeout(8000) });
            if (response.status === 403) {
                result.textContent = "Core details require an admin console session.";
                refresh.hidden = true;
                return;
            }
            if (!response.ok) throw new Error("Core snapshot unavailable");
            const { settings, core } = await response.json();
            result.textContent = `Current web server process: ${mib(core.rssBytes)} RSS, ${mib(core.heapUsedBytes)} heap in use, uptime ${core.uptimeSeconds} s. Worker metrics are not included.`;
            for (const setting of settings) {
                const row = document.createElement("li");
                row.textContent = `${setting.key}: ${setting.value} (${provenance.get(setting.source) || "Unknown source"})`;
                rows.append(row);
            }
            refresh.hidden = false;
        } catch {
            result.textContent = "Core details are unavailable.";
            refresh.hidden = false;
        } finally {
            refresh.disabled = false;
        }
    }
    details.addEventListener("toggle", load);
    refresh.addEventListener("click", load);
}

const count = (counts, key) => Number.isSafeInteger(counts?.[key]) && counts[key] >= 0 ? counts[key] : 0;

export async function consoleHealth(signal = AbortSignal.timeout(8000)) {
    const response = await apiFetch("/api/health", { cache: "no-store", credentials: "same-origin", signal });
    if (!response.ok) throw new Error("Health unavailable");
    const { status, counts } = await response.json();
    const label = statusLabel.get(status) || "Unknown";
    return `Health: ${label}. Visible projects: ${count(counts, "ok")} OK, ${count(counts, "degraded")} degraded, ${count(counts, "down")} unavailable.`;
}

export function systemPane(pane) {
    const summary = document.createElement("p");
    summary.setAttribute("role", "status");
    const refresh = document.createElement("button");
    refresh.type = "button";
    refresh.textContent = "Refresh health";
    const settings = document.createElement("p");
    settings.textContent = "This view shows Global settings only. For an effective project value, open that workspace's Settings. Use the Console to edit Global settings.";
    const link = document.createElement("a");
    link.href = "/console";
    link.textContent = "Open console";
    pane.append(summary, refresh, settings, link);
    detailsPane(pane);
    const disposeResources = coreResourcePane(pane);
    const resetValidation = validationPane(pane);
    async function load() {
        refresh.disabled = true;
        summary.textContent = "Loading console health…";
        try {
            summary.textContent = await consoleHealth();
        } catch {
            summary.textContent = "Console health is unavailable.";
        } finally {
            refresh.disabled = false;
        }
    }
    refresh.addEventListener("click", load);
    load();
    return { dispose: () => { disposeResources(); resetValidation(); } };
}
