/*
|--------------------------------------------------------------------------
| Notifications page (M5-7)
|--------------------------------------------------------------------------
|
| The Notify chip opens it. It says what the browser allows (and, when it
| blocks them, how to allow them in the browser's site settings), holds
| the master switch and one switch per kind — run finished, needs
| approval, run failed — each kept in this browser, and sends a test
| notification. Notifications only show while the console is in the
| background; the page says so.
|--------------------------------------------------------------------------
*/

import { state } from "./store.js";
import { html, mountInModal } from "./dom.js";
import { Toggle } from "./form-controls.js";
import { NOTIFY_KINDS, permissionHelp, permissionState, readKinds } from "./notification-prefs.js";
import {
    notificationApi, sendTestNotification, setNotificationsEnabled, setNotifyKind
} from "./conversations-controller.js";
import { openDialog } from "./dialog.js";


export function NotificationsBody({ view, actions }) {

    const help = permissionHelp(view.permission);
    const kinds = view.kinds;

    return html`<section class="notify-page">
        <div class=${`notify-permission notify-permission--${view.permission}`} role="status" id="notifyPermission">
            <span class="notify-permission-title">Browser permission: ${help.title}</span>
            <span class="notify-permission-text muted">${help.text}</span>
        </div>
        <div class="notify-row notify-row--master">
            <span class="notify-row-main">
                <span class="notify-row-title">Background notifications</span>
                <span class="notify-row-detail muted">Only while this tab is in the background.</span>
            </span>
            <${Toggle} checked=${view.enabled} label="Background notifications" className="notify-master"
                disabled=${view.permission === "unsupported"} onChange=${actions.setEnabled} />
        </div>
        <div class="notify-kinds" aria-disabled=${view.enabled ? "false" : "true"}>
            ${NOTIFY_KINDS.map(kind => html`<div class="notify-row" key=${kind.id} data-kind=${kind.id}>
                <span class="notify-row-main">
                    <span class="notify-row-title">${kind.label}</span>
                    <span class="notify-row-detail muted">${kind.detail}</span>
                </span>
                <${Toggle} checked=${kinds[kind.id] !== false} label=${kind.label} className="notify-kind"
                    disabled=${!view.enabled} onChange=${on => actions.setKind(kind.id, on)} />
            </div>`)}
        </div>
        <div class="notify-actions">
            <button type="button" class="button notify-test" disabled=${view.permission === "unsupported"}
                onClick=${actions.test}>Send a test notification</button>
        </div>
    </section>`;
}


function currentView() {

    return {
        permission: permissionState(notificationApi()),
        enabled: Boolean(state.notificationsEnabled),
        kinds: state.notifyKinds || readKinds()
    };
}


const actions = {
    setEnabled: on => setNotificationsEnabled(on),
    setKind: (id, on) => setNotifyKind(id, on),
    test: () => sendTestNotification()
};


export function openNotifications() {

    let dispose = () => {};

    const handle = openDialog({
        title: "Notifications",
        subtitle: "When a conversation in the background needs you",
        className: "notifications-modal",
        onClose: () => dispose()
    });

    dispose = mountInModal(handle, () => NotificationsBody({ view: currentView(), actions }), ["notifications"]);

    return handle;
}
