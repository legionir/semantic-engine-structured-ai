/*
|--------------------------------------------------------------------------
| Schedules (roadmap P5-07)
|--------------------------------------------------------------------------
|
| The Schedules dialog: list the jobs (refreshed every 15 s while open,
| so the next run and the last result stay current), create one, run it
| now, switch it or its webhook on and off, delete it. Deleting asks
| twice, on the same button.
|--------------------------------------------------------------------------
*/

import { state, touch } from "./store.js";
import { mountInModal } from "./dom.js";
import { apiRequest } from "./operator-api.js";
import { createSchedulesState, emptyForm, SchedulesBody } from "./schedules-view.js";

let timer = null;


function view() {

    if (!state.schedules) state.schedules = createSchedulesState();

    return state.schedules;
}


function changed() {
    touch("schedules");
}


function browserZone() {

    try {
        return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    } catch {
        return "UTC";
    }
}


export async function refreshSchedules() {

    const target = view();
    const result = await apiRequest("/api/schedules");

    if (result.ok) {
        target.data = result.payload;
        target.error = null;
    } else {
        target.error = result.error;
    }

    changed();

    return result.ok;
}


/* runs a request for one job; the list is read again after it */
async function act(id, request) {

    const target = view();

    target.busy.add(id);
    target.error = null;
    changed();

    const result = await request();

    target.busy.delete(id);
    if (!result.ok) target.error = result.error;
    await refreshSchedules();

    return result;
}


const actions = {

    refresh: () => refreshSchedules(),

    openForm() {
        view().form = emptyForm(browserZone(), state.currentProjectId || state.projects?.[0]?.id || "");
        view().cronError = null;
        changed();
    },

    closeForm() {
        view().form = null;
        changed();
    },

    /* W4-7: the cron redraws its sentence or its problem as it is typed */
    setCron(value) {
        const target = view();
        target.form.cron = value;
        target.cronError = null;
        changed();
    },

    setField(field, value) {
        view().form[field] = value;
        if (["project_id", "mode", "threshold", "missed"].includes(field)) changed();
    },

    async create() {

        const target = view();
        const form = target.form;

        target.saving = true;
        target.error = null;
        changed();

        const result = await apiRequest("/api/schedules", {
            json: {
                name: form.name,
                project_id: form.project_id,
                cron: form.cron,
                timezone: form.timezone,
                task: form.task,
                missed: form.missed,
                approval: { mode: form.mode, threshold: form.threshold }
            }
        });

        target.saving = false;

        if (result.ok) {
            target.form = null;
            await refreshSchedules();
        } else if (/cron/i.test(String(result.error || ""))) {
            /* the server's word on the cron goes under the field */
            target.cronError = result.error;
            changed();
        } else {
            target.error = result.error;
            changed();
        }
    },

    runNow: id => act(id, () => apiRequest(`/api/schedules/${encodeURIComponent(id)}/run`, { json: {} })),

    toggle: job => act(job.id, () => apiRequest(`/api/schedules/${encodeURIComponent(job.id)}`, { method: "PATCH", json: { enabled: !job.enabled } })),

    async webhook(job) {

        const result = await act(job.id, () => apiRequest(`/api/schedules/${encodeURIComponent(job.id)}/webhook`, { json: { enabled: !job.webhook } }));
        const target = view();

        if (result.ok && result.payload.secret) {
            const base = window.__structuredAiBasePath || "";
            target.secret = { name: job.name, secret: result.payload.secret, url: `${location.origin}${base}${result.payload.path}` };
            target.copied = false;
            changed();
        }
    },

    async remove(id) {

        const target = view();

        if (target.confirmDelete !== id) {
            target.confirmDelete = id;
            changed();
            return;
        }

        target.confirmDelete = null;
        await act(id, () => apiRequest(`/api/schedules/${encodeURIComponent(id)}`, { method: "DELETE" }));
    },

    async copySecret() {

        const target = view();

        try {
            await navigator.clipboard.writeText(target.secret.secret);
            target.copied = true;
        } catch {
            target.error = "The browser did not allow copying; select the secret instead.";
        }
        changed();
    },

    dismissSecret() {
        view().secret = null;
        changed();
    }
};


function schedule() {

    clearTimeout(timer);

    if (!state.schedulesModal) return;

    timer = setTimeout(async () => {
        await refreshSchedules();
        schedule();
    }, state.schedulesRefreshMs || 15000);
}


export function openSchedules() {

    if (state.schedulesModal?.isOpen()) return state.schedulesModal;

    let dispose = () => {};

    const handle = Modal.open({
        title: "Schedules",
        subtitle: "Tasks that run on their own, on a cron schedule or from a webhook",
        size: "large",
        className: "schedules-modal",
        onClose: () => {
            clearTimeout(timer);
            timer = null;
            dispose();
            state.schedulesModal = null;
            view().secret = null;
        }
    });

    state.schedulesModal = handle;
    dispose = mountInModal(handle, () => SchedulesBody({ view: view(), projects: state.projects, actions }), ["schedules", "projects"]);

    void refreshSchedules().then(schedule);

    return handle;
}


export const schedulesInternals = { actions, refreshSchedules };
