import { html } from "./dom.js";
import { touch } from "./store.js";
import { openModelPicker } from "./model-picker.js";
import { layerPickerGroups, loadProviderModels, parseProviders, providerEnabled } from "./providers-models.js";

const LIMIT = 10;
const ROLE = { MAIN: "Main", L1: "L1", L2: "L2", L3: "L3+", SUMMARY: "Summary" };
const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);
const keyFor = role => `ENDPOINT_${role}_MODEL_CHAIN`;
export const isModelChain = setting => Object.keys(ROLE).some(role => setting.key === keyFor(role));

function savedRefs(setting) {
    if (!setting?.value) return [];
    try {
        const refs = JSON.parse(setting.value);
        return Array.isArray(refs) ? refs.filter(ref => typeof ref === "string" && ref.includes("/")) : [];
    } catch { return []; }
}

export const hasModelChain = setting => savedRefs(setting).length > 0;

function layerDraft(ui, setting) {
    ui.chains ??= new Map();
    const existing = ui.chains.get(setting.key);
    if (existing?.busy || (existing && !same(existing.refs, existing.base))) return existing;
    const refs = savedRefs(setting);
    if (existing) {
        existing.refs = refs;
        existing.base = refs;
        return existing;
    }
    const draft = { refs, base: refs, drag: null, note: "", error: "", busy: false };
    ui.chains.set(setting.key, draft);
    return draft;
}

function reorder(draft, ref, to, section, keepFocus) {
    const from = draft.refs.indexOf(ref);
    if (draft.busy || from < 0 || to < 0 || to >= draft.refs.length || from === to) return;
    const next = [...draft.refs];
    next.splice(from, 1);
    next.splice(to, 0, ref);
    draft.refs = next;
    draft.error = "";
    draft.note = `${ref} moved to position ${to + 1} of ${next.length}.`;
    touch("settings");
    if (keepFocus) requestAnimationFrame(() => section.querySelectorAll(".routing-grip")[to]?.focus());
}

function chooseModel(draft, role) {
    const groups = () => layerPickerGroups({ key: `ENDPOINT_${role}_MODEL`, value: "" })
        .map(group => ({ ...group, models: group.models.filter(model => !draft.refs.includes(`${group.prefix}/${model}`)) }));
    openModelPicker({
        title: `Add model to ${ROLE[role]}`,
        list: () => ({}),
        groups,
        regions: ["settings"],
        onRefresh: () => groups().forEach(group => loadProviderModels(group.prefix, { refresh: true })),
        onChoose: ref => {
            const named = groups().some(group => ref.startsWith(`${group.prefix}/`));
            if (!named || draft.refs.includes(ref) || draft.refs.length >= LIMIT) {
                draft.error = "Choose a new model from an enabled provider.";
            } else {
                draft.refs = [...draft.refs, ref];
                draft.error = "";
                draft.note = `${ref} added at position ${draft.refs.length}.`;
            }
            touch("settings");
        }
    });
}

function ModelRow({ modelRef: ref, index, draft }) {
    const slash = ref.indexOf("/");
    const provider = ref.slice(0, slash);
    const model = ref.slice(slash + 1);
    const move = (event, to) => reorder(draft, ref, to, event.currentTarget.closest("details"), true);
    return html`<li class="routing-row" data-routing-index=${index}
        onDragOver=${event => {
            if (!draft.drag || draft.busy || draft.drag === ref) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = "move";
        }}
        onDrop=${event => {
            if (!draft.drag) return;
            event.preventDefault();
            const dragged = draft.drag;
            draft.drag = null;
            reorder(draft, dragged, index, event.currentTarget.closest("details"), false);
        }}>
        <div class="routing-identity">
            <button type="button" class="ghost routing-grip" draggable=${draft.busy ? "false" : "true"}
                aria-label=${`Reorder ${ref}, position ${index + 1}`}
                title="Drag to reorder or press Up or Down"
                disabled=${draft.busy}
                onKeyDown=${event => {
                    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
                    event.preventDefault();
                    move(event, index + (event.key === "ArrowUp" ? -1 : 1));
                }}
                onDragStart=${event => {
                    draft.drag = ref;
                    event.dataTransfer.effectAllowed = "move";
                    event.dataTransfer.setData("text/plain", String(index + 1));
                }}
                onDragEnd=${() => { draft.drag = null; }}><span aria-hidden="true">⠿</span></button>
            <div class="routing-model">
                <div><span class="routing-priority">${index + 1}. ${index === 0 ? "Primary" : "Fallback"}</span>
                    <span class="routing-provider">${provider}</span></div>
                <span class="routing-name">${model}</span>
            </div>
        </div>
        <div class="routing-actions">
            <button type="button" class="ghost" aria-label=${`Move ${ref} up`} disabled=${draft.busy || index === 0}
                onClick=${event => move(event, index - 1)}>Up</button>
            <button type="button" class="ghost" aria-label=${`Move ${ref} down`} disabled=${draft.busy || index + 1 === draft.refs.length}
                onClick=${event => move(event, index + 1)}>Down</button>
            <button type="button" class="ghost" aria-label=${`Remove ${ref}`} disabled=${draft.busy}
                onClick=${event => {
                    const section = event.currentTarget.closest("details");
                    draft.refs = draft.refs.filter(item => item !== ref);
                    draft.error = "";
                    draft.note = `${ref} removed.`;
                    touch("settings");
                    requestAnimationFrame(() => (section.querySelectorAll(".routing-grip")[Math.min(index, draft.refs.length - 1)] || section.querySelector(".routing-add:not([disabled]), .routing-save:not([disabled])"))?.focus());
                }}>Remove</button>
        </div>
    </li>`;
}

function LayerChain({ role, setting, ui, canPick, status, onSave }) {
    const draft = layerDraft(ui, setting);
    const dirty = !same(draft.refs, draft.base);
    return html`<details class="routing-layer" data-routing-role=${role} open=${role === "MAIN"}>
        <summary><span>${ROLE[role]}</span><span class="routing-count">${draft.refs.length} / ${LIMIT} models</span></summary>
        <div class="routing-body">
            ${role === "L3" ? html`<p class="routing-hint">For agent depth 3 and deeper.</p>` : null}
            ${draft.refs.length ? html`<ol class="routing-chain" aria-label=${`${ROLE[role]} model order`}>
                ${draft.refs.map((ref, index) => html`<${ModelRow} key=${ref} modelRef=${ref} index=${index} draft=${draft} />`)}
            </ol>` : html`<p class="routing-hint">No chain. Existing model settings apply.</p>`}
            <div class="routing-footer">
                <button type="button" class="ghost routing-add" disabled=${draft.busy || !canPick || draft.refs.length >= LIMIT}
                    onClick=${() => chooseModel(draft, role)}>Add model</button>
                <button type="button" class="ghost" disabled=${draft.busy || !dirty} onClick=${() => {
                    draft.refs = draft.base;
                    draft.error = "";
                    draft.note = "Unsaved changes discarded.";
                    touch("settings");
                }}>Discard</button>
                <button type="button" class="primary routing-save" disabled=${draft.busy || !dirty}
                    onClick=${async () => {
                        draft.busy = true;
                        draft.error = "";
                        draft.note = "";
                        touch("settings");
                        try {
                            if (await onSave(setting, JSON.stringify(draft.refs))) {
                                draft.base = draft.refs;
                                draft.note = `${ROLE[role]} routing saved.`;
                            }
                        } finally {
                            draft.busy = false;
                            touch("settings");
                        }
                    }} aria-label="Save order">${draft.busy ? "Saving…" : "Save"}</button>
            </div>
            <p class="routing-feedback" role="status">${draft.note}</p>
            ${draft.error || (dirty && status?.kind === "rejected") ? html`<p class="routing-error" role="alert">${draft.error || status.message}</p>` : null}
        </div>
    </details>`;
}

export function ModelRoutingSettings({ settings, providers, status, ui, term, onSave }) {
    if (!settings.length || !onSave) return null;
    const canPick = parseProviders(providers).entries.some(providerEnabled);
    const layers = Object.entries(ROLE).map(([role, label]) => ({ role, label, setting: settings.find(item => item.key === keyFor(role)) }));
    const show = !term || "models routing fallbacks chain order providers".includes(term) || layers.some(({ label, setting }) =>
        label.toLowerCase().includes(term) || savedRefs(setting).some(ref => ref.toLowerCase().includes(term)));
    return html`<section class="group model-routing" aria-labelledby="model-routing-title" hidden=${!show}>
        <h3 id="model-routing-title">Model routing</h3>
        <div class="group-card routing-panel">
            <p class="routing-hint">The first model runs first. If it errors before output, the next model can take over. Drag to reorder, or use Up and Down. Save each layer separately.</p>
            ${canPick ? null : html`<p class="routing-hint">Add or enable a provider above to add models.</p>`}
            ${layers.filter(({ setting }) => setting).map(({ role, setting }) => html`<${LayerChain} key=${role}
                role=${role} setting=${setting} ui=${ui} status=${status.get(setting.key)} canPick=${canPick} onSave=${onSave} />`)}
        </div>
    </section>`;
}
