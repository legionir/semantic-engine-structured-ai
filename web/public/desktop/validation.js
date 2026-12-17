import { apiFetch } from "../app/auth-transport.js";

const statuses = new Map([["queued", "Queued"], ["running", "Running"], ["blocked", "Needs local review"], ["paused", "Paused"],
    ["completed", "Completed"], ["failed", "Failed"], ["cancelled", "Canceled"]]);

function add(parent, name, text) {
    const node = document.createElement(name);
    node.textContent = text;
    parent.append(node);
    return node;
}

function time(ms) {
    const date = new Date(ms);
    return Number.isSafeInteger(ms) && !Number.isNaN(+date) ? date.toLocaleString() : "Unavailable";
}

function renderTask(root, task) {
    const row = add(root, "li", "");
    const details = add(row, "details", "");
    add(details, "summary", `${statuses.get(task.status)}: ${task.packageId}`);
    add(details, "p", `Task ${task.id} · Updated ${time(task.updatedAt)} · Attempts: ${task.attempts}`);
    if (task.readyAt !== null) add(details, "p", `Eligible at ${time(task.readyAt)}`);
    if (task.leaseUntil !== null) add(details, "p", `Lease deadline: ${time(task.leaseUntil)}`);
    if (task.reviewRequired) add(details, "p", "Waiting for the local operator. The Desktop cannot release or decline this task.");
    if (!task.lastAttempt) return;
    const attempt = task.lastAttempt;
    add(details, "p", `Worker ID: ${attempt.worker} · ${attempt.outcome}. ${attempt.hasCheckpoint ? "Validation checkpoint recorded." : "No checkpoint for this attempt."}`);
    const sample = attempt.metrics;
    if (sample) add(details, "p", `Worker sample: ${(sample.rssBytes / 1024 ** 2).toFixed(1)} MiB RSS after validation; ${(sample.cpuMicros / 1000).toFixed(2)} ms validation CPU; ${(sample.validationMicros / 1000).toFixed(2)} ms validation elapsed. Not peak memory.`);
}

export function validationPane(pane) {
    const details = add(pane, "details", "");
    details.className = "os-system-details os-validation";
    add(details, "summary", "Local validation Worker records");
    const status = add(details, "p", "");
    status.setAttribute("role", "status");
    const refresh = add(details, "button", "Refresh validation records");
    refresh.type = "button";
    refresh.hidden = true;
    const rows = add(details, "ul", "");
    let pending;
    async function load() {
        if (!details.open || pending) return;
        const current = new AbortController();
        pending = current;
        refresh.disabled = true;
        rows.replaceChildren();
        status.textContent = "Loading validation records…";
        try {
            const response = await apiFetch("/api/agent-os/v1/validation-status", {
                cache: "no-store", credentials: "same-origin", signal: AbortSignal.any([current.signal, AbortSignal.timeout(8000)])
            });
            if (pending !== current) return;
            if (response.status === 403 || response.status === 404) {
                status.textContent = response.status === 403 ? "Validation records require an admin console session." : "The preview validation store is not configured.";
                refresh.hidden = true;
                return;
            }
            if (!response.ok) throw new Error("Worker records unavailable");
            const data = await response.json();
            if (pending !== current) return;
            if (data.schemaVersion !== 1 || data.kind !== "manifest-validation" || !Array.isArray(data.tasks)) throw new Error("Unknown validation records");
            const counts = [...statuses].filter(([key]) => Number.isSafeInteger(data.counts?.[key]) && data.counts[key] > 0)
                .map(([key, label]) => `${data.counts[key]} ${key === "blocked" ? "awaiting review" : label.toLowerCase()}`);
            status.textContent = counts.length ? `In the preview catalog directory: ${counts.join(", ")}.${data.truncated ? " Showing the latest 10 records." : ""}` : "No system validation records in the preview catalog directory.";
            for (const task of data.tasks.slice(0, 10)) if (statuses.has(task.status)) renderTask(rows, task);
            refresh.hidden = false;
        } catch {
            if (pending === current) {
                status.textContent = "Validation records are unavailable.";
                refresh.hidden = false;
            }
        } finally {
            if (pending === current) { pending = null; refresh.disabled = false; }
        }
    }
    function reset() { pending?.abort(); pending = null; rows.replaceChildren(); refresh.disabled = false; }
    details.addEventListener("toggle", () => { if (details.open) load(); else reset(); });
    refresh.addEventListener("click", load);
    return reset;
}
