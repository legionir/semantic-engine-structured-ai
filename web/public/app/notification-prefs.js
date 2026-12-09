/*
|--------------------------------------------------------------------------
| Notification preferences (M5-7)
|--------------------------------------------------------------------------
|
| Which background notifications the operator wants, kept in this
| browser: the master switch (structured-ai.notifications, "on"/"off", as
| before) and one switch per kind — a run finished (or was stopped), a
| run needs an approval, a run failed — all on until turned off.
| permissionState() names what the browser allows, and permissionHelp()
| says, in words, how to change it.
|--------------------------------------------------------------------------
*/

export const PREFERENCE_KEY = "structured-ai.notifications";
export const KINDS_KEY = "structured-ai.notifications.kinds";

export const NOTIFY_KINDS = Object.freeze([
    { id: "finished", label: "Run finished", detail: "A conversation in the background finished or was stopped." },
    { id: "approval", label: "Needs approval", detail: "A run is waiting for you to approve a step." },
    { id: "error", label: "Run failed", detail: "A run in the background ended with an error." }
]);


/* a summary change (conversationChanges) → the switch that governs it */
export function kindOf(change) {

    if (change === "approval") return "approval";
    if (change === "failed") return "error";

    return "finished";
}


function storage() {

    try {
        return typeof localStorage !== "undefined" ? localStorage : null;
    } catch {
        return null;
    }
}


export function readEnabled() {

    try {
        return storage()?.getItem(PREFERENCE_KEY) === "on";
    } catch {
        return false;
    }
}


export function writeEnabled(enabled) {

    try {
        storage()?.setItem(PREFERENCE_KEY, enabled ? "on" : "off");
    } catch {
        /* a browser without storage forgets the choice on reload */
    }
}


export function readKinds() {

    const kinds = Object.fromEntries(NOTIFY_KINDS.map(kind => [kind.id, true]));

    try {
        const saved = JSON.parse(storage()?.getItem(KINDS_KEY) || "{}");
        for (const kind of NOTIFY_KINDS) {
            if (typeof saved?.[kind.id] === "boolean") kinds[kind.id] = saved[kind.id];
        }
    } catch {
        /* an unreadable value keeps every kind on */
    }

    return kinds;
}


export function writeKinds(kinds) {

    try {
        storage()?.setItem(KINDS_KEY, JSON.stringify(kinds));
    } catch {
        /* see writeEnabled */
    }
}


/* "granted" | "denied" | "default" | "unsupported" */
export function permissionState(Api) {

    if (!Api) return "unsupported";

    return ["granted", "denied"].includes(Api.permission) ? Api.permission : "default";
}


export function permissionHelp(permission) {

    switch (permission) {
        case "granted":
            return { title: "Allowed", text: "This browser lets the console show notifications." };
        case "denied":
            return {
                title: "Blocked",
                text: "The browser blocks notifications for this page. Open the site settings (the icon left of the address), set Notifications to Allow, then reload this page."
            };
        case "unsupported":
            return {
                title: "Not available",
                text: "This browser cannot show notifications here. On an iPhone or iPad, add the console to the Home Screen and open it from there."
            };
        default:
            return { title: "Not asked yet", text: "Turning notifications on asks the browser for permission once." };
    }
}
