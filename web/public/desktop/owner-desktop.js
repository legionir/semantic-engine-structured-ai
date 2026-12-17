import { apiFetch } from "../app/auth-transport.js";

async function request(input) {
    const options = { cache: "no-store", credentials: "same-origin", signal: AbortSignal.timeout(8000) };
    if (input) Object.assign(options, { method: "PUT", body: JSON.stringify(input), headers: { "content-type": "application/json" } });
    const response = await apiFetch("/api/agent-os/v1/owner-desktop", options);
    const data = await response.json();
    if (!response.ok) throw Object.assign(new Error("Private layout unavailable"), { status: response.status, code: data.code });
    if (data.schemaVersion !== 1 || !Number.isSafeInteger(data.revision) || data.revision < 0 || typeof data.restoreOnSignIn !== "boolean") throw new Error("Unknown private layout version");
    return data;
}

export function installOwnerDesktop({ readLayout, restoreLayout }) {
    const panel = document.getElementById("os-owner-desktop");
    const save = document.getElementById("os-save-owner-layout");
    const restore = document.getElementById("os-restore-owner-layout");
    const preference = document.getElementById("os-restore-owner-at-sign-in");
    const status = document.getElementById("os-owner-layout-status");
    let current = null;
    let busy = false;
    function controls() {
        save.disabled = preference.disabled = busy || current === null;
        restore.disabled = busy || !current?.layout;
    }
    function hide() { current = null; panel.hidden = true; }
    function ownerError(error) {
        if ([401, 403, 404].includes(error.status)) { hide(); return; }
        status.textContent = "The saved layout could not be verified. Your current Desktop is unchanged.";
    }
    function apply(data, before) {
        if (!data.layout) { status.textContent = "There is no saved layout to restore."; return; }
        if (JSON.stringify(readLayout()) !== before) {
            status.textContent = "Your layout changed while we checked. Nothing was replaced. Click Restore when ready.";
            return;
        }
        const result = restoreLayout(data.layout, data.targets);
        status.textContent = !result.applied ? result.reason : result.omitted
            ? `Restored the saved layout. ${result.omitted} unavailable window${result.omitted === 1 ? " was" : "s were"} skipped.` : "Restored the saved layout.";
    }
    const initialLayout = JSON.stringify(readLayout());
    request().then(result => {
        current = result;
        panel.hidden = false;
        preference.checked = result.restoreOnSignIn;
        status.textContent = result.layout ? "A saved layout is available." : "No saved layout yet.";
        if (result.restoreOnSignIn) apply(result, initialLayout);
        controls();
    }).catch(error => {
        // A scoped or token-only session must not gain a private-layout control.
        if (![401, 403, 404].includes(error.status)) {
            panel.hidden = false;
            status.textContent = "Couldn’t check the saved layout. Reload the Desktop to try again.";
        }
    });
    preference.addEventListener("change", () => { status.textContent = "Click Save current layout to keep this preference."; });
    save.addEventListener("click", async () => {
        if (busy || !current) return;
        busy = true;
        const layout = readLayout();
        controls();
        status.textContent = "Saving current layout…";
        try {
            current = await request({ revision: current.revision, layout, restoreOnSignIn: preference.checked });
            status.textContent = JSON.stringify(layout) === JSON.stringify(readLayout()) ? "Saved the current layout." : "Saved the layout from when you clicked Save. This Desktop has newer changes.";
        } catch (error) {
            if (error.code === "OS_OWNER_DESKTOP_CONFLICT") {
                try {
                    current = await request();
                    status.textContent = "Another session saved a layout. Nothing was overwritten. Restore it, or click Save current layout to replace it.";
                } catch (failure) { ownerError(failure); }
            } else if (error.code === "OS_OWNER_DESKTOP_INVALID") {
                status.textContent = "This layout could not be saved. Close extra windows or remove extra pins and try again (24 windows, 32 pins maximum).";
            } else ownerError(error);
        } finally {
            busy = false;
            controls();
        }
    });
    restore.addEventListener("click", async () => {
        if (busy || !current?.layout) return;
        busy = true;
        const before = JSON.stringify(readLayout());
        controls();
        status.textContent = "Checking saved targets…";
        try {
            current = await request();
            preference.checked = current.restoreOnSignIn;
            apply(current, before);
        } catch (error) {
            ownerError(error);
        } finally {
            busy = false;
            controls();
        }
    });
}
