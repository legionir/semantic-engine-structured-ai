import { apiFetch } from "../app/auth-transport.js";

const labels = new Map([
    ["os.package.registered.v1", "Installed"], ["os.package.removed.v1", "Removed"],
    ["os.package.updated.v1", "Updated"], ["os.package.rolled-back.v1", "Rolled back"],
    ["os.package.enabled.v1", "Enabled"], ["os.package.disabled.v1", "Disabled"],
    ["os.package.service-granted.v1", "Service access granted"], ["os.package.service-revoked.v1", "Service access revoked"]
]);

function add(parent, tag, text) {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    parent.append(node);
    return node;
}

export function packageHistory(parent, findPackage) {
    const details = add(parent, "details");
    details.className = "os-package-history";
    add(details, "summary", "System package history");
    const status = add(details, "p");
    status.setAttribute("role", "status");
    const refresh = add(details, "button", "Refresh package history");
    refresh.type = "button";
    refresh.hidden = true;
    const items = add(details, "ol");
    let request;
    async function load() {
        if (!details.open || request) return;
        const current = new AbortController();
        request = current;
        refresh.disabled = true;
        status.textContent = "Loading package history…";
        items.replaceChildren();
        try {
            const response = await apiFetch("/api/agent-os/v1/package-history", {
                cache: "no-store", credentials: "same-origin", signal: AbortSignal.any([current.signal, AbortSignal.timeout(8000)])
            });
            if (response.status === 403 || response.status === 404) {
                if (request === current) {
                    refresh.hidden = true;
                    status.textContent = response.status === 403 ? "System package history requires an admin session." : "System package history is not enabled.";
                }
                return;
            }
            if (!response.ok) throw new Error("History unavailable");
            const data = await response.json();
            if (request !== current) return;
            if (data.schemaVersion !== 1 || !Array.isArray(data.events)) throw new Error("Unknown history version");
            const seen = new Set();
            for (const event of data.events.slice(0, 20)) {
                const label = labels.get(event?.name);
                const when = new Date(event?.at);
                if (!label || event.source !== "catalog" || !Number.isSafeInteger(event.at) || !Number.isFinite(+when) || seen.has(event.id)) continue;
                seen.add(event.id);
                const row = add(items, "li", `${label}: ${event.packageId} ${event.version} · `);
                const time = add(row, "time", when.toLocaleString());
                time.dateTime = when.toISOString();
                row.append(` · Actor: ${event.actor} · Package catalog`);
                if (event.findInLauncher === true) {
                    const find = add(row, "button", "Find in launcher");
                    find.type = "button";
                    find.setAttribute("aria-label", `Find ${event.packageId} in launcher`);
                    find.onclick = () => findPackage(event.packageId);
                }
            }
            refresh.hidden = false;
            status.textContent = seen.size ? data.truncated ? "Showing the latest 20 catalog events." : `${seen.size} catalog events shown.` : "No system package history yet.";
        } catch {
            if (request === current) {
                status.textContent = "System package history is unavailable.";
                refresh.hidden = false;
            }
        } finally {
            if (request === current) { request = null; refresh.disabled = false; }
        }
    }
    function reset() {
        request?.abort();
        request = null;
        items.replaceChildren();
        refresh.disabled = false;
    }
    details.addEventListener("toggle", () => { if (details.open) load(); else reset(); });
    refresh.addEventListener("click", load);
    return reset;
}
