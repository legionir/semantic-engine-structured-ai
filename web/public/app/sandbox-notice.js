/*
|--------------------------------------------------------------------------
| Sandbox notice before a run (RT-11 / M5-6 / U3)
|--------------------------------------------------------------------------
|
| /api/health says how terminal commands run (sandbox.mode, terminal,
| isolated). The run-outcome card says it after a run; the operator has
| to know it BEFORE one starts:
|
|   - test mode     only the red "Test mode" badge in the header, for as
|                   long as it lasts (commands run without isolation, on
|                   this machine); the badge is a button that opens
|                   Settings filtered to the sandbox settings. There is
|                   no banner in the chat for it.
|   - deny          an amber banner: terminal commands are disabled
|   - bwrap/docker… nothing (isolated, the normal case)
|
| The banner's action opens the same sandbox settings; it can be
| dismissed for this page. It is drawn with the chat's first paint
| (main.js), before the rest of the console has loaded, from a
| /api/health asked for at the same time.
|--------------------------------------------------------------------------
*/

import { state, touch } from "./store.js";
import { bind, html, mount } from "./dom.js";


const el = id => document.getElementById(id);


/* pure: what to say about /api/health's sandbox, or null */
export function sandboxNotice(health) {

    const sandbox = health && health.sandbox;

    if (!sandbox || typeof sandbox !== "object") return null;

    if (sandbox.mode === "test") {
        return {
            tone: "danger",
            label: "Test mode",
            text: "The server is in test mode: terminal commands run without isolation, with this machine's files and environment. Use it only for the repository's tests.",
            dismissible: false
        };
    }

    if (sandbox.terminal === false) {
        return {
            tone: "warn",
            label: "No sandbox",
            text: "Terminal commands are disabled: no OS sandbox is configured. Install bwrap (or Docker/Podman) and set PROCESS_SANDBOX_MODE to let the agent run commands.",
            dismissible: true
        };
    }

    return null;
}


export async function openSandboxSettings() {

    const { openSettings } = await import("./settings-controller.js");

    openSettings({ filter: "process_sandbox" });
}


export function SandboxBanner() {

    const notice = sandboxNotice(state.gatewayHealth);

    /* test mode is said by the header's badge alone */
    if (!notice || notice.tone === "danger") return null;
    if (notice.dismissible && state.sandboxNoticeDismissed === notice.label) return null;

    return html`<section
        class=${`sandbox-banner tone-${notice.tone}`}
        role="status"
        data-testid="sandbox-banner"
        key="sandbox-banner"
    >
        <strong class="sandbox-banner-label">${notice.label}</strong>
        <p class="sandbox-banner-text">${notice.text}</p>
        <div class="sandbox-banner-actions">
            <button type="button" class="ghost sandbox-banner-settings" onClick=${() => void openSandboxSettings()}>Sandbox settings</button>
            ${notice.dismissible ? html`<button
                type="button"
                class="ghost sandbox-banner-dismiss"
                aria-label="Dismiss"
                title="Hide until the page is reloaded"
                onClick=${() => { state.sandboxNoticeDismissed = notice.label; touch("health"); }}
            >Dismiss</button>` : null}
        </div>
    </section>`;
}


/* the header badge: red while the server is in test mode */
function syncTestModeChip() {

    const chip = el("sandboxModeChip");

    if (!chip) return;

    const test = sandboxNotice(state.gatewayHealth)?.tone === "danger";

    chip.hidden = !test;
}


/* the badge opens the sandbox settings, as the old banner's button did */
function bindTestModeChip() {

    const chip = el("sandboxModeChip");

    if (!chip || chip.dataset.bound === "1") return;

    chip.dataset.bound = "1";
    chip.addEventListener("click", () => void openSandboxSettings());
}


/* main.js mounts it with the chat's first paint (the banner is often the
   page's largest text); mountViews calls it again, which keeps that one */
let mounted = false;


export function mountSandboxNotice() {

    if (mounted) return;
    mounted = true;

    const host = el("sandboxBanner");

    if (host) mount(host, SandboxBanner, ["health"]);

    bindTestModeChip();
    bind(["health"], syncTestModeChip);
}
