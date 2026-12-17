import { apiFetch } from "../app/auth-transport.js";

const fields = Object.entries({ goals: "Goals", decisions: "Decisions", files: "Files noted", requirements: "Requirements",
    constraints: "Constraints", facts: "Facts", open_tasks: "Open tasks noted", done: "Completed items noted" });

export function projectMemory(root, projectId) {
    const details = document.createElement("details");
    details.className = "os-project-directory os-project-memory";
    const heading = document.createElement("summary");
    heading.textContent = "Project memory summary";
    const status = document.createElement("p");
    status.setAttribute("role", "status");
    status.textContent = "Open to load memory counts if your session has access.";
    const list = document.createElement("ul");
    details.append(heading, status, list);
    root.append(details);
    let loading = false;
    details.addEventListener("toggle", async () => {
        if (!details.open || loading) return;
        loading = true;
        list.replaceChildren();
        status.textContent = "Loading memory summary…";
        try {
            const response = await apiFetch(`/api/projects/${encodeURIComponent(projectId)}/memory-summary`, {
                credentials: "same-origin", cache: "no-store", signal: AbortSignal.timeout(8000)
            });
            if (!response.ok) throw new Error("Unavailable");
            const data = await response.json();
            if (data.schemaVersion !== 1 || data.project_id !== projectId) throw new Error("Unavailable");
            if (data.present) {
                for (const [key, label] of fields) {
                    const value = data.counts?.[key];
                    if (!Number.isSafeInteger(value) || value < 0) continue;
                    const line = document.createElement("li");
                    line.textContent = `${label}: ${value}`;
                    list.append(line);
                }
                const updated = typeof data.updatedAt === "string" ? new Date(data.updatedAt) : null;
                status.textContent = updated && !Number.isNaN(updated.valueOf()) ? `Updated ${updated.toLocaleString()}. Counts only.` : "Counts only.";
            } else status.textContent = "No stored memory for this project.";
        } catch {
            status.textContent = "The memory summary is unavailable for this session.";
        } finally {
            loading = false;
        }
    });
}
