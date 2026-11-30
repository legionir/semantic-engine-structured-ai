/*
|--------------------------------------------------------------------------
| Preview
|--------------------------------------------------------------------------
|
| Open an app that runs on this server in the browser: by path, by
| subdomain or through a public tunnel, and send it test requests. The
| list refreshes every few seconds while the dialog is open (every second
| while a tunnel is starting). A subdomain or tunnel link carries a
| one-time ticket, so the new tab is opened first — inside the click, so
| no popup blocker stops it — and pointed at the link once it arrives.
|--------------------------------------------------------------------------
*/

import { state, touch } from "./store.js";
import { mountInModal } from "./dom.js";
import { apiRequest } from "./operator-api.js";
import { createPreviewState, PreviewBody } from "./preview-view.js";


let timer = null;


async function copyText(text) {
    try {
        await navigator.clipboard.writeText(text);
        return true;
    } catch {
        return false;
    }
}


function view() {

    if (!state.preview) state.preview = createPreviewState();

    return state.preview;
}


function changed() {
    touch("preview");
}


function schedule() {

    clearTimeout(timer);

    if (!state.previewModal) return;

    const starting = view().data?.tunnels?.some(tunnel => tunnel.status === "starting");

    timer = setTimeout(async () => {
        await refreshPreview();
        schedule();
    }, starting ? 1000 : state.previewRefreshMs || 3000);
}


export async function refreshPreview() {

    const target = view();
    const result = await apiRequest("/api/preview");

    if (result.ok) {
        target.data = result.payload;
        target.error = null;
    } else {
        target.error = result.error;
    }

    changed();

    return result.ok;
}


/* "Name: value" lines → [{name, value}] */
export function parseHeaderLines(text) {

    return String(text || "")
        .split(/\r?\n/)
        .map(line => line.trim())
        .filter(Boolean)
        .map(line => {
            const colon = line.indexOf(":");
            return colon > 0
                ? { name: line.slice(0, colon).trim(), value: line.slice(colon + 1).trim() }
                : { name: line, value: "" };
        });
}


const actions = {

    tab(id) {
        view().tab = id;
        changed();
    },

    setManual(value) {
        view().manual = value;
    },

    addPort() {

        const target = view();
        const port = Number(target.manual);

        if (!Number.isInteger(port) || port < 1 || port > 65535) {
            target.error = "A port is a whole number from 1 to 65535.";
        } else {
            if (!target.added.includes(port)) target.added.push(port);
            target.manual = "";
            target.error = null;
        }

        changed();
    },

    setProvider(name) {
        view().provider = name;
        changed();
    },

    async open(port, kind, tunnelId = null) {

        const target = view();

        if (kind === "path") {
            window.open(`/preview/${port}/`, "_blank", "noopener");
            return;
        }

        const tab = window.open("", "_blank");
        const result = await apiRequest("/api/preview/links", { json: { port, kind, tunnel_id: tunnelId } });

        if (!result.ok) {
            tab?.close();
            target.error = result.error;
            changed();
            return;
        }

        if (tab) {
            tab.opener = null;
            tab.location.href = result.payload.url;
        } else {
            target.error = "The browser blocked the new tab; allow pop-ups for this console and try again.";
            changed();
        }
    },

    async startTunnel(port) {

        const target = view();
        const key = `tunnel:${port}`;

        target.busy.add(key);
        target.error = null;
        changed();

        const result = await apiRequest("/api/preview/tunnels", { json: { port, provider: target.provider || target.data?.provider } });

        target.busy.delete(key);
        if (!result.ok) target.error = result.error;

        await refreshPreview();
        schedule();
    },

    async stopTunnel(id) {

        const target = view();

        target.busy.add(id);
        changed();

        const result = await apiRequest(`/api/preview/tunnels/${encodeURIComponent(id)}`, { method: "DELETE" });

        target.busy.delete(id);
        if (!result.ok) target.error = result.error;

        await refreshPreview();
    },

    async copy(text) {

        const target = view();

        if (await copyText(text)) {
            target.copied = text;
            changed();
            setTimeout(() => {
                if (target.copied === text) {
                    target.copied = null;
                    changed();
                }
            }, 1500);
        } else {
            target.error = "The browser did not allow copying; select the address instead.";
            changed();
        }
    },

    testPort(port) {
        const target = view();
        target.tester.port = String(port);
        target.tab = "tester";
        changed();
    },

    setTester(field, value) {
        view().tester[field] = value;
        if (field === "method") changed();
    },

    async send() {

        const tester = view().tester;

        tester.sending = true;
        tester.error = null;
        changed();

        const result = await apiRequest("/api/preview/request", {
            json: {
                port: Number(tester.port),
                method: tester.method,
                path: tester.path.trim() || "/",
                headers: parseHeaderLines(tester.headers),
                body: ["GET", "HEAD"].includes(tester.method) ? "" : tester.body
            }
        });

        tester.sending = false;

        if (result.ok) {
            tester.result = result.payload;
        } else {
            tester.error = result.error;
            tester.result = null;
        }

        changed();
    }
};


export function openPreview() {

    if (state.previewModal?.isOpen()) return state.previewModal;

    let dispose = () => {};

    const handle = Modal.open({
        title: "Preview",
        subtitle: "Open an app running on this server, or send it a request",
        size: "large",
        className: "preview-modal",
        onClose: () => {
            clearTimeout(timer);
            timer = null;
            dispose();
            state.previewModal = null;
        }
    });

    state.previewModal = handle;
    dispose = mountInModal(handle, () => PreviewBody({ view: view(), actions }), ["preview"]);

    void refreshPreview().then(schedule);

    return handle;
}


export const previewInternals = { actions, refreshPreview };
