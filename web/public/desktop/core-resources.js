import { apiFetch } from "../app/auth-transport.js";

const label = new Map([["below-watch", "Below watch level"], ["watch", "Watch"], ["high", "High"]]);
const mib = bytes => `${(bytes / 1024 ** 2).toFixed(1)} MiB`;
const natural = value => Number.isSafeInteger(value) && value >= 0;

function readout(snapshot) {
    const { heap, cpu } = snapshot ?? {};
    if (snapshot?.schemaVersion !== 1 || snapshot.measuredProcess !== "core-web" ||
        !label.has(heap?.level) || ![snapshot.rssBytes, snapshot.sampledAt, heap.usedBytes, heap.limitBytes, heap.percentOfLimit,
            cpu?.userMicros, cpu?.systemMicros].every(natural) || !heap.limitBytes || heap.percentOfLimit > 100) {
        throw new Error("Unsupported Core resource snapshot");
    }
    const cpuSeconds = ((cpu.userMicros + cpu.systemMicros) / 1e6).toFixed(2);
    return [`Core heap: ${label.get(heap.level)}.`,
        `${mib(heap.usedBytes)} of ${mib(heap.limitBytes)} V8 heap limit (${heap.percentOfLimit}%).`,
        `${mib(snapshot.rssBytes)} process RSS; ${cpuSeconds} s of accumulated CPU time.`].join(" ");
}

export function coreResourcePane(pane) {
    const details = document.createElement("details");
    details.className = "os-system-details";
    const heading = document.createElement("summary");
    heading.textContent = "Core resources";
    const result = document.createElement("p");
    result.setAttribute("role", "status");
    const limits = document.createElement("p");
    limits.textContent = "Core V8 heap only. Watch at 75%, high at 90%. No quota or Worker/host monitoring.";
    const refresh = document.createElement("button");
    refresh.type = "button";
    refresh.textContent = "Refresh resources";
    refresh.hidden = true;
    details.append(heading, result, refresh, limits);
    pane.append(details);
    let request = null;
    let disposed = false;
    const abort = () => {
        request?.abort();
        request = null;
        refresh.disabled = false;
    };
    async function load() {
        if (disposed || !details.open || request) return;
        const current = new AbortController();
        request = current;
        refresh.disabled = true;
        result.textContent = "Loading Core resources…";
        try {
            const response = await apiFetch("/api/agent-os/v1/core-resource-status", { credentials: "same-origin", cache: "no-store",
                signal: AbortSignal.any([current.signal, AbortSignal.timeout(8000)]) });
            if (current.signal.aborted) return;
            if (response.status === 403) {
                result.textContent = "Core resources require an admin console session.";
                refresh.hidden = true;
                return;
            }
            if (!response.ok) throw new Error("Core resources unavailable");
            const snapshot = await response.json();
            if (current.signal.aborted) return;
            result.textContent = readout(snapshot);
            refresh.hidden = false;
        } catch {
            if (current.signal.aborted) return;
            result.textContent = "Core resource measurements are unavailable.";
            refresh.hidden = false;
        } finally {
            if (request === current) { request = null; refresh.disabled = false; }
        }
    }
    details.addEventListener("toggle", () => { if (details.open) load(); else abort(); });
    refresh.addEventListener("click", load);
    return () => { disposed = true; abort(); };
}
