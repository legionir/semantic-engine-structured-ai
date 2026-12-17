/*
|--------------------------------------------------------------------------
| Console deep links from the home page (review #21)
|--------------------------------------------------------------------------
|
| The home page's quick actions open the console at the thing they name:
|
|   /console?open=new-task      the task box, focused
|   /console?open=new-project   the New project dialog
|   /console?open=terminal      the terminal
|   /console?open=files         the authenticated file manager
|   /console?open=llm-settings  the LLM settings (Home's "Connect a model")
|
| Each does what the console's own button does. The parameter is removed
| from the address once acted on (replaceState), so a reload or Back does
| not open the dialog again; any other parameter (project=…) stays.
|--------------------------------------------------------------------------
*/

import { el } from "./console-core.js";


export const DEEP_LINKS = Object.freeze({
    "new-task": () => el("task")?.focus(),
    "new-project": () => el("newProjectButton")?.click(),
    terminal: () => el("terminalButton")?.click(),
    files: () => el("filesButton")?.click(),
    "llm-settings": () => el("llmSettingsButton")?.click()
});


export function deepLinkOf(search) {

    const name = new URLSearchParams(search || "").get("open");

    return name && Object.hasOwn(DEEP_LINKS, name) ? name : null;
}


export function applyDeepLink(location = globalThis.location, history = globalThis.history) {

    const search = location?.search || "";

    if (!new URLSearchParams(search).has("open")) return null;

    const name = deepLinkOf(search);
    const params = new URLSearchParams(search);
    params.delete("open");
    const rest = params.toString();

    try {
        history?.replaceState?.(history.state ?? null, "", `${location.pathname}${rest ? `?${rest}` : ""}${location.hash || ""}`);
    } catch {
        /* a sandboxed frame may refuse it; the action still runs */
    }

    if (name) DEEP_LINKS[name]();

    return name;
}
