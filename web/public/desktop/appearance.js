import { appearanceRequest as request, prepareAppearance as prepare, selectAppearance as select } from "./appearance-resources.js";

const byId = id => document.getElementById(id);
const empty = () => ({ light: {}, dark: {} });
function button(text, action) {
    const node = document.createElement("button");
    node.type = "button";
    node.textContent = text;
    node.addEventListener("click", action);
    return node;
}

export function installAppearance() {
    const launcher = byId("os-appearance-open"), reset = byId("os-appearance-reset"), dialog = byId("os-appearance-dialog");
    const notice = byId("os-appearance-notice"), status = byId("os-appearance-status"), choices = byId("os-appearance-choices");
    const inheritance = byId("os-appearance-inherit"), rollback = byId("os-appearance-rollback"), builtIn = byId("os-appearance-builtin");
    const preview = byId("os-appearance-preview"), confirm = byId("os-appearance-confirm"), candidate = byId("os-appearance-candidate");
    const mounts = new Map([[document.body, { project: null, mounted: null, seq: 0 }]]);
    let context, plan, resetting = false, enabled = false, busy = false, opening = 0;
    const active = () => mounts.get(document.body);

    function discardPreview() {
        plan?.loaded?.style.remove();
        plan = null;
        select(candidate, null);
        preview.hidden = true;
        confirm.hidden = true;
    }
    function apply(node, state, loaded, forceBuiltIn) {
        const old = state.mounted;
        state.mounted = loaded;
        select(node, loaded, forceBuiltIn);
        if (old !== loaded) old?.style.remove();
    }
    function warn(state, text) {
        (state.notice || notice).textContent = text || "";
    }
    function markEnabled(value) {
        const wasEnabled = enabled;
        enabled = value;
        launcher.hidden = !value;
        reset.hidden = !value;
        for (const [node, state] of mounts) if (state.button) {
            state.button.hidden = !value;
            if (value && !wasEnabled && node.isConnected) refresh(node, state);
        }
    }

    async function refresh(node, state) {
        if (resetting) return;
        const seq = ++state.seq;
        const current = () => seq === state.seq && mounts.get(node) === state && !resetting;
        try {
            const data = await request(state.project);
            if (!current()) return;
            if (state.project === null) markEnabled(true);
            state.data = data;
            if (data.current?.mountId !== state.mounted?.view.mountId) {
                const loaded = await prepare(data.current, state.project);
                if (!current()) { loaded?.style.remove(); return; }
                apply(node, state, loaded, state.project !== null && data.builtIn);
            } else if (!data.current) select(node, null, state.project !== null && data.builtIn);
            warn(state, data.reason);
        } catch (error) {
            if (!current()) return;
            // An unverified saved preference is never kept across a scope or authorization failure.
            const wasThemed = Boolean(state.mounted);
            apply(node, state, null, state.project !== null && [401, 403, 404].includes(error.status));
            if (state.project === null && [401, 403, 404].includes(error.status)) markEnabled(false);
            if (wasThemed || (state.project !== null && enabled)) warn(state, "The saved appearance could not be verified. Using the fallback appearance.");
        }
    }

    function setBusy(value) {
        busy = value;
        for (const control of dialog.querySelectorAll("button:not([data-os-appearance-close]), input, select")) control.disabled = value;
        rollback.disabled = value || !context?.data?.canRollback;
    }
    function catalog(data) {
        choices.replaceChildren(new Option("Choose a reviewed revision", ""));
        for (const entry of data.catalog) choices.add(new Option(`${entry.name} v${entry.version} (${entry.digest.slice(0, 10)})`, entry.digest));
        if (data.current && data.catalog.some(entry => entry.digest === data.current.bundle)) choices.value = data.current.bundle;
        const overrides = data.current?.overrides || empty();
        const mode = byId("os-appearance-override-mode");
        const showOverride = () => {
            byId("os-appearance-accent").value = overrides[mode.value]["accent.decoration"] || "";
            byId("os-appearance-wallpaper").value = overrides[mode.value]["desktop.wallpaper"] || "";
            byId("os-appearance-density").value = overrides[mode.value]["density.decorative"] ?? "";
        };
        mode.onchange = showOverride;
        choices.onchange = () => {
            for (const id of ["os-appearance-accent", "os-appearance-wallpaper", "os-appearance-density"]) byId(id).value = "";
            mode.onchange = null;
            discardPreview();
        };
        showOverride();
    }

    async function show(node) {
        if (!enabled || reset.disabled) return;
        resetting = false;
        const seq = ++opening;
        const state = mounts.get(node);
        if (!state) return;
        if (!dialog.open) dialog.showModal();
        discardPreview();
        context = { node, state, project: state.project, data: null };
        byId("os-appearance-title").textContent = state.project === null ? "My Desktop appearance" : `Appearance: ${state.title}`;
        inheritance.hidden = state.project === null;
        status.textContent = "Checking the reviewed catalog…";
        setBusy(true);
        try {
            const data = await request(state.project);
            if (seq !== opening) return;
            context.data = data;
            catalog(data);
            status.textContent = data.reason || (data.current ? `Current: ${data.current.name} v${data.current.version}.` :
                data.builtIn ? "Using the built-in appearance." : "Inheriting the Desktop appearance.");
        } catch (error) { if (seq === opening) status.textContent = error.message; }
        finally { if (seq === opening) setBusy(false); }
    }

    async function run(action) {
        if (!context?.data || busy) return;
        const scope = context;
        const seq = opening;
        setBusy(true);
        try { await action(scope, () => opening === seq && dialog.open); }
        catch (error) { if (opening === seq) status.textContent = error.message; }
        finally { if (opening === seq) setBusy(false); }
    }

    function makePreview(action) {
        return run(async (scope, current) => {
            discardPreview();
            const bundle = action === "activate" ? choices.value : null;
            if (action === "activate" && !bundle) throw new Error("Choose a reviewed theme revision first.");
            const overrides = bundle ? (bundle === scope.data.current?.bundle ? structuredClone(scope.data.current.overrides) : empty()) : null;
            if (overrides) {
                const values = overrides[byId("os-appearance-override-mode").value];
                for (const [id, role] of [["accent", "accent.decoration"], ["wallpaper", "desktop.wallpaper"], ["density", "density.decorative"]]) {
                    const value = byId(`os-appearance-${id}`).value.trim();
                    if (value) values[role] = id === "density" ? Number(value) : value;
                    else delete values[role];
                }
            }
            status.textContent = "Loading the exact reviewed appearance…";
            const result = await request(scope.project, "/preview", "POST", { revision: scope.data.revision, action, bundle, overrides });
            const loaded = await prepare(result.preview, scope.project);
            if (!current()) { loaded?.style.remove(); return; }
            plan = { ...result, loaded };
            select(candidate, loaded);
            preview.hidden = false;
            confirm.hidden = false;
            const label = result.preview ? `${result.preview.name} v${result.preview.version}` : result.fallback === "inherit" ? "inherited Desktop appearance" : "built-in appearance";
            byId("os-appearance-sample-title").textContent = label;
            confirm.textContent = `Use ${label}`;
            status.textContent = `Preview only. Your ${scope.project === null ? "Desktop" : "project pane"} has not changed.`;
        });
    }

    function commit(action) {
        return run(async (scope, current) => {
            const ticket = action === "commit" ? plan?.ticket : null;
            if (action === "commit" && !ticket) return;
            const prepared = action === "commit" ? plan.loaded : null;
            const expected = action === "commit" ? plan.revision : scope.data.revision;
            const state = scope.state;
            const seq = ++state.seq;
            const data = await request(scope.project, "", "PUT", { action, revision: expected, ticket });
            if (current() && seq === state.seq && !resetting && prepared?.view.mountId === data.current?.mountId) {
                if (plan) plan.loaded = null;
                apply(scope.node, state, prepared, scope.project !== null && data.builtIn);
            } else await refresh(scope.node, state);
            if (!current()) return;
            discardPreview();
            scope.data = data;
            catalog(data);
            status.textContent = "Appearance saved. Windows and project data were not changed.";
        });
    }

    launcher.addEventListener("click", () => show(document.body));
    reset.addEventListener("click", async () => {
        if (resetting) return;
        resetting = true;
        reset.disabled = true;
        try {
            // Clearing the visual slot comes first, even with broken styles or networking.
            for (const [node, state] of mounts) { state.seq++; apply(node, state, null, false); }
            let completed = false;
            for (let attempt = 0; attempt < 2 && !completed; attempt++) {
                const data = await request(null);
                try { active().data = await request(null, "", "PUT", { action: "reset", revision: data.revision, ticket: null }); completed = true; }
                catch (error) { if (error.status !== 409 || attempt === 1) throw error; }
            }
            notice.textContent = "Built-in appearance restored on Desktop and in project panes.";
        } catch { notice.textContent = "Built-in appearance is on for this tab. The server reset could not be saved."; }
        finally { reset.disabled = false; }
    });
    byId("os-appearance-stage").addEventListener("click", () => makePreview("activate"));
    rollback.addEventListener("click", () => makePreview("rollback"));
    dialog.addEventListener("change", discardPreview);
    confirm.addEventListener("click", () => commit("commit"));
    inheritance.addEventListener("click", () => commit("inherit"));
    builtIn.addEventListener("click", () => commit("builtin"));
    dialog.addEventListener("close", () => { opening++; discardPreview(); context = null; busy = false; setBusy(false); });
    byId("os-appearance-close").addEventListener("click", () => dialog.close());
    function refreshAll() {
        for (const [node, state] of mounts) {
            if (!node.isConnected) { state.mounted?.style.remove(); mounts.delete(node); }
            else if (node === document.body || enabled) refresh(node, state);
        }
    }
    globalThis.addEventListener("focus", refreshAll);
    globalThis.setInterval(() => { if (enabled && document.visibilityState === "visible") refreshAll(); }, 60_000);
    new MutationObserver(() => {
        for (const [node, state] of mounts) if (!node.isConnected) { state.mounted?.style.remove(); mounts.delete(node); }
    }).observe(byId("os-windows"), { childList: true });
    refresh(document.body, active());
    return {
        project(pane, app) {
            const state = { project: app.projectId, title: app.title, mounted: null, seq: 0 };
            state.button = button("Project appearance", () => show(pane));
            state.button.className = "os-appearance-project";
            state.button.hidden = !enabled;
            state.notice = document.createElement("p");
            state.notice.className = "os-appearance-project-notice";
            state.notice.setAttribute("role", "status");
            pane.prepend(state.button, state.notice);
            pane.querySelector(".os-project-workspace")?.classList.add("os-theme-pane-content");
            mounts.set(pane, state);
            if (enabled) refresh(pane, state);
        }
    };
}
