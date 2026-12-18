import { apiFetch } from "../app/auth-transport.js";

function append(parent, tag, text) {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    parent.append(node);
    return node;
}

function panel(parent, projectId, spec, signal) {
    const details = append(parent, "details");
    details.className = `os-project-directory os-project-${spec.key}`;
    append(details, "summary", spec.title);
    if (spec.note) append(details, "p", spec.note);
    for (const [label, href] of spec.links || []) append(details, "a", label).href = href;
    const status = append(details, "p", `Open to load ${spec.title.toLowerCase()}.`);
    status.setAttribute("role", "status");
    const refresh = append(details, "button", "Refresh");
    refresh.type = "button";
    const list = append(details, "ul");
    let loaded = false;
    async function load() {
        if (refresh.disabled || signal.aborted) return;
        refresh.disabled = true;
        list.replaceChildren();
        status.textContent = "Loading…";
        try {
            const response = await apiFetch(`/api/projects/${encodeURIComponent(projectId)}/${spec.route ?? spec.key}`, {
                cache: "no-store", credentials: "same-origin", signal: AbortSignal.any([signal, AbortSignal.timeout(8000)])
            });
            if (!response.ok) {
                const code = spec.errors && (await response.json().catch(() => null))?.code;
                if (!signal.aborted && spec.errors?.has(code)) {
                    status.textContent = spec.errors.get(code);
                    return;
                }
                throw new Error("Request failed");
            }
            const data = await response.json();
            const rows = data?.[spec.field ?? spec.key];
            if (data?.project_id !== projectId || !Array.isArray(rows) || (spec.versioned && data.schemaVersion !== 1) ||
                (spec.kind && data.kind !== spec.kind)) throw new Error("Unknown project view");
            if (signal.aborted) return;
            const entries = rows.filter(item => spec.allow(item, projectId)).slice(0, 20);
            for (const item of entries) append(list, "li", spec.format(item));
            status.textContent = entries.length ? `${entries.length} shown.${data.truncated ? " The list is limited to the latest entries." : ""}` : spec.empty;
            loaded = true;
        } catch {
            if (!signal.aborted) status.textContent = "Unavailable in this session.";
        } finally {
            refresh.disabled = false;
        }
    }
    details.addEventListener("toggle", () => { if (details.open && !loaded) load(); });
    refresh.addEventListener("click", load);
}

function sessionLabel(item) {
    const base = item.title.trim().slice(0, 90) || "Untitled session";
    const date = new Date(item.updated_at);
    return (typeof item.updated_at === "string" || Number.isSafeInteger(item.updated_at)) && !Number.isNaN(date.valueOf())
        ? `${base} · ${date.toLocaleDateString()}` : base;
}

const jobStatus = new Map([["queued", "Queued"], ["running", "Running"], ["done", "Done"], ["failed", "Failed"], ["cancelled", "Canceled"], ["planned", "Planned"]]);

const workerStatus = new Map([
    ["queued", "Queued"], ["running", "Running"], ["paused", "Paused"], ["blocked", "Blocked"],
    ["completed", "Completed"], ["failed", "Failed"], ["cancelled", "Canceled"]
]);
const reviewStatus = new Map([["pending", "Review pending"], ["approved", "Review approved"],
    ["refused", "Review denied"], ["cancelled", "Review canceled"]]);
const taskId = /^[a-f0-9-]{36}$/;
const attemptId = /^attempt-[a-f0-9-]{36,64}$/;
const packageId = /^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/;

function workerTime(at) {
    const date = new Date(at);
    return Number.isSafeInteger(at) && !Number.isNaN(date.valueOf()) ? ` · ${date.toLocaleString()}` : "";
}

function workerLabel(item) {
    const review = reviewStatus.get(item.review?.decision);
    const lines = [`${item.package_id}: ${workerStatus.get(item.status)}${workerTime(item.updated_at)}`];
    if (item.checkpoint_recorded) lines.push("Validation checkpoint recorded");
    if (review) lines.push(`${review}${item.review.at === item.updated_at ? "" : workerTime(item.review.at)}`);
    if (typeof item.task_id === "string" && taskId.test(item.task_id)) lines.push(`Task ID: ${item.task_id}`);
    if (typeof item.last_attempt_id === "string" && attemptId.test(item.last_attempt_id)) lines.push(`Latest attempt: ${item.last_attempt_id}`);
    return lines.join("\n");
}

export function projectDirectory(parent, id, dashboard, signal) {
    panel(parent, id, {
        key: "agents", versioned: true, title: "Project agents", empty: "No project agents are configured.",
        allow: item => Boolean(item && typeof item.name === "string"), format: item => item.name.slice(0, 100)
    }, signal);
    panel(parent, id, {
        key: "jobs", versioned: true, title: "Tasks and tracked Console jobs", empty: "No tracked Console jobs for this project.",
        links: [["Open plan in Console", dashboard("plan")], ["Open Agent Runs in Console", dashboard("runs")]],
        allow: (item, projectId) => item?.project_id === projectId && typeof item.job_id === "string" && /^[a-f0-9-]{36}$/.test(item.job_id) && jobStatus.has(item.status),
        format: item => `${jobStatus.get(item.status)} · ${item.job_id}`
    }, signal);
    panel(parent, id, {
        key: "worker-validation", field: "tasks", route: "desktop-summary?view=manifest-validation", versioned: true, kind: "manifest-validation",
        title: "Manifest Worker tasks", empty: "No manifest-validation tasks in this project.",
        note: "Read-only. These tasks validate package manifests, not Console runs.",
        errors: new Map([["OS_PROJECT_VALIDATION_DISABLED", "Manifest validation is not configured."],
            ["OS_PROJECT_VALIDATION_UNAVAILABLE", "The Worker store could not be read. Try Refresh."]]),
        allow: item => typeof item?.package_id === "string" && item.package_id.length <= 100 && packageId.test(item.package_id) && workerStatus.has(item.status),
        format: workerLabel
    }, signal);
    panel(parent, id, {
        key: "sessions", title: "Saved sessions", empty: "No saved sessions for this project.",
        links: [["Open sessions in Console", dashboard("sessions")]],
        allow: (item, projectId) => Boolean(item && typeof item.title === "string" && item.project_id === projectId), format: sessionLabel
    }, signal);
}
