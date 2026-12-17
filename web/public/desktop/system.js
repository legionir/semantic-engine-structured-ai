import { apiFetch } from "../app/auth-transport.js";

const statusLabel = new Map([["ok", "OK"], ["degraded", "Degraded"], ["down", "Unavailable"]]);
const count = (counts, key) => Number.isSafeInteger(counts?.[key]) && counts[key] >= 0 ? counts[key] : 0;

export function systemPane(pane) {
    const summary = document.createElement("p");
    summary.setAttribute("role", "status");
    const refresh = document.createElement("button");
    refresh.type = "button";
    refresh.textContent = "Refresh health";
    const settings = document.createElement("p");
    settings.textContent = "Theme is a browser preference. Use Theme at the top of the Desktop to change it. Server and project settings remain in the existing console.";
    const link = document.createElement("a");
    link.href = "/console";
    link.textContent = "Open console";
    pane.append(summary, refresh, settings, link);
    async function load() {
        refresh.disabled = true;
        summary.textContent = "Loading console health…";
        try {
            const response = await apiFetch("/api/health", { cache: "no-store", credentials: "same-origin", signal: AbortSignal.timeout(8000) });
            if (!response.ok) throw new Error("Health unavailable");
            const { status, counts } = await response.json();
            const label = statusLabel.get(status) || "Unknown";
            summary.textContent = `Health: ${label}. Visible projects: ${count(counts, "ok")} OK, ${count(counts, "degraded")} degraded, ${count(counts, "down")} unavailable.`;
        } catch {
            summary.textContent = "Console health is unavailable.";
        } finally {
            refresh.disabled = false;
        }
    }
    refresh.addEventListener("click", load);
    load();
}
