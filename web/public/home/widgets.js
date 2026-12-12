/*
|--------------------------------------------------------------------------
| Home page: widgets
|--------------------------------------------------------------------------
|
| The widgets come from /api/dashboard (one JSON file each on the server)
| and their values from /api/dashboard/widgets/:id/data, which the server
| fetches and trims. Nothing here runs code from a widget: a widget only
| names fields and how to format them. /api/dashboard/stream says when a
| file changed, and the page redraws without a reload.
*/

import { render } from "../vendor/preact.module.js";
import { createEventSource } from "../app/auth-transport.js";
import { iconVNode } from "../ui/icon.js";
import { showToast } from "../ui/toast.js";
import { api, html } from "./api.js";

const LOCALE = "en";

const state = {
    loaded: false,
    error: "",
    sections: [],
    errors: [],
    canEdit: false,
    editing: false,
    data: new Map(),
    timers: new Map()
};

let container = null;


function epochMs(value) {

    if (typeof value === "number") return value < 1e12 ? value * 1000 : value;

    const parsed = Date.parse(value);

    return Number.isNaN(parsed) ? null : parsed;
}


function relative(ms) {

    const seconds = Math.round((ms - Date.now()) / 1000);
    const rtf = new Intl.RelativeTimeFormat(LOCALE, { numeric: "auto" });
    const steps = [["year", 31536000], ["month", 2592000], ["day", 86400], ["hour", 3600], ["minute", 60]];

    for (const [unit, size] of steps) {
        if (Math.abs(seconds) >= size) return rtf.format(Math.round(seconds / size), unit);
    }

    return rtf.format(seconds, "second");
}


/* one value as a field asks for it; "—" when the source has none */
export function formatValue(value, spec = {}) {

    if (value === null || value === undefined || value === "") return "—";

    const mapped = spec.map && Object.prototype.hasOwnProperty.call(spec.map, String(value));
    const digits = Number.isInteger(spec.decimals) ? spec.decimals : undefined;
    const number = Number(value);
    let text = String(value);

    if (mapped) {
        text = spec.map[String(value)];
    } else if (["number", "currency", "percent"].includes(spec.format) && Number.isFinite(number)) {
        const sign = spec.signed && number > 0 ? "+" : "";
        if (spec.format === "currency") {
            text = sign + new Intl.NumberFormat(LOCALE, {
                style: "currency",
                currency: spec.currency || "USD",
                minimumFractionDigits: digits,
                maximumFractionDigits: digits ?? 2
            }).format(number);
        } else {
            text = sign + new Intl.NumberFormat(LOCALE, {
                minimumFractionDigits: digits,
                maximumFractionDigits: digits ?? (spec.format === "percent" ? 1 : 2)
            }).format(number) + (spec.format === "percent" ? "%" : "");
        }
    } else if (["date", "time", "datetime", "relative"].includes(spec.format)) {
        const ms = epochMs(value);
        if (ms !== null) {
            const date = new Date(ms);
            text =
                spec.format === "date" ? date.toLocaleDateString(LOCALE, { dateStyle: "medium" })
                    : spec.format === "time" ? date.toLocaleTimeString(LOCALE, { timeStyle: "short" })
                        : spec.format === "datetime" ? date.toLocaleString(LOCALE, { dateStyle: "medium", timeStyle: "short" })
                            : relative(ms);
        }
    }

    return `${spec.prefix || ""}${text}${spec.suffix || ""}`;
}


function trend(value, spec) {

    if (!spec.signed || !Number.isFinite(Number(value))) return "";

    return Number(value) > 0 ? "up" : Number(value) < 0 ? "down" : "";
}


function schedule(widget) {

    clearTimeout(state.timers.get(widget.id));

    if (!widget.source) return;

    state.timers.set(widget.id, setTimeout(() => loadData(widget), widget.source.refresh * 1000));
}


async function loadData(widget, force = false) {

    if (!widget.source) return;

    const previous = state.data.get(widget.id);
    state.data.set(widget.id, { ...(previous || {}), loading: true });
    draw();

    try {
        const result = await api(`/api/dashboard/widgets/${encodeURIComponent(widget.id)}/data${force ? "?force=1" : ""}`);
        state.data.set(widget.id, result);
    } catch (error) {
        state.data.set(widget.id, { ok: false, error: error.message });
    }

    schedule(widget);
    draw();
}


export async function loadWidgets() {

    try {
        const payload = await api("/api/dashboard");
        state.sections = payload.sections || [];
        state.errors = payload.errors || [];
        state.canEdit = payload.can_edit === true;
        if (!state.canEdit) state.editing = false;
        state.error = "";
    } catch (error) {
        state.error = error.message;
    }

    state.loaded = true;

    const ids = new Set(state.sections.flatMap(section => section.widgets.map(widget => widget.id)));

    for (const [id, timer] of state.timers) {
        if (!ids.has(id)) {
            clearTimeout(timer);
            state.timers.delete(id);
            state.data.delete(id);
        }
    }

    draw();

    for (const section of state.sections) {
        for (const widget of section.widgets) loadData(widget);
    }
}


/* B12: no native confirm. Edit mode guards the delete, and the toast's
   Undo puts the widget back through the same PUT the editor uses. */
async function removeWidget(widget) {

    try {
        await api(`/api/dashboard/widgets/${encodeURIComponent(widget.id)}`, { method: "DELETE" });
    } catch (error) {
        state.error = error.message;
        draw();
        return;
    }

    await loadWidgets();

    showToast({
        message: `Removed "${widget.title}"`,
        actionLabel: "Undo",
        duration: 6000,
        onAction: async () => {
            try {
                await api(`/api/dashboard/widgets/${encodeURIComponent(widget.id)}`, { method: "PUT", body: widget });
                await loadWidgets();
            } catch (error) {
                state.error = error.message;
                draw();
            }
        }
    });
}


function Values({ widget, data }) {

    if (widget.display === "list") {

        const rows = data.rows || [];

        if (rows.length === 0) return html`<p class="widget-empty">Nothing to show.</p>`;

        return html`
            <table class="widget-list">
                <thead><tr>${widget.fields.map(spec => html`<th scope="col">${spec.label}</th>`)}</tr></thead>
                <tbody>
                    ${rows.map(row => html`<tr>${widget.fields.map((spec, index) => html`
                        <td class=${trend(row[index], spec)}>${formatValue(row[index], spec)}</td>`)}</tr>`)}
                </tbody>
            </table>`;
    }

    const values = data.values || [];

    return html`
        <dl class="widget-values">
            ${widget.fields.map((spec, index) => html`
                <div class=${`widget-value${index === 0 ? " lead" : ""}`}>
                    <dt>${spec.label}</dt>
                    <dd class=${trend(values[index], spec)}>${formatValue(values[index], spec)}</dd>
                </div>`)}
        </dl>`;
}


/* Q7-5 CLS: the loading placeholder mirrors the loaded body's DOM shape
   (same fields/columns, blank values) so the widget box keeps its geometry
   when data arrives. Screen readers get a polite status line instead. */
function WidgetSkeleton({ widget }) {

    if (widget.display === "list") {
        return html`
            <table class="widget-list" aria-hidden="true">
                <thead><tr>${(widget.fields || []).map(spec => html`<th scope="col">${spec.label}</th>`)}</tr></thead>
                <tbody>
                    ${[0, 1, 2].map(() => html`<tr>${(widget.fields || []).map(() => html`<td>&nbsp;</td>`)}</tr>`)}
                </tbody>
            </table>`;
    }

    return html`
        <dl class="widget-values" aria-hidden="true">
            ${(widget.fields || []).map((spec, index) => html`
                <div class=${`widget-value${index === 0 ? " lead" : ""}`}>
                    <dt>${spec.label}</dt>
                    <dd>&nbsp;</dd>
                </div>`)}
        </dl>`;
}


function Widget({ widget, Heading }) {

    const data = state.data.get(widget.id) || { loading: Boolean(widget.source) };
    const failed = data.ok === false;
    const loaded = data.values || data.rows;
    const title = widget.link
        ? html`<a href=${widget.link} target="_blank" rel="noopener noreferrer">${widget.title}</a>`
        : widget.title;

    return html`
        <article class=${`widget${data.loading ? " loading" : ""}`} data-widget=${widget.id}>
            <header class="widget-head">
                <${Heading} class="widget-title">${title}<//>
                ${widget.source && html`
                    <button type="button" class="widget-tool refresh" title="Refresh" aria-label=${`Refresh ${widget.title}`}
                        onClick=${() => loadData(widget, true)}></button>`}
                ${state.editing && html`
                    <button type="button" class="widget-remove" aria-label=${`Remove ${widget.title}`}
                        onClick=${() => removeWidget(widget)}>Remove</button>`}
            </header>
            ${widget.text && html`<p class="widget-text">${widget.text}</p>`}
            ${widget.source && loaded && html`<${Values} widget=${widget} data=${data} />`}
            ${widget.source && !loaded && !failed && html`<${WidgetSkeleton} widget=${widget} />`}
            ${widget.source && !loaded && !failed && html`<span class="visually-hidden" role="status">Loading ${widget.title}…</span>`}
            ${failed && html`<p class="widget-error" role="status">${data.error}</p>`}
            ${data.stale && html`<p class="widget-stale" title=${data.error}>Showing the last values; the source is not answering.</p>`}
        </article>`;
}


function Widgets() {

    const onlyDefaultSection = state.sections.length === 1 && state.sections[0].name === "Widgets";

    return html`
        <header class="home-widgets-header">
            <h2 id="homeWidgetsTitle" class="home-widgets-title">Widgets</h2>
            ${state.canEdit && html`
                <button type="button" class="home-widgets-edit s-btn ${state.editing ? "s-btn--primary" : "s-btn--tonal"}"
                    aria-label="Edit widgets" title=${state.editing ? "Done editing widgets" : "Edit widgets"}
                    aria-pressed=${state.editing ? "true" : "false"}
                    onClick=${() => { state.editing = !state.editing; draw(); }}>
                    ${iconVNode(state.editing ? "check" : "edit", { size: 20 })}
                </button>`}
        </header>
        ${!state.loaded && html`<p class="home-muted">Loading widgets…</p>`}
        ${state.editing && html`<p class="home-muted">Tap Remove on a widget; Undo brings it back.</p>`}
        ${state.error && html`<p class="widget-error" role="alert">${state.error}</p>`}
        ${state.sections.map(section => html`
            <section class="home-section" aria-label=${onlyDefaultSection ? undefined : section.name}>
                ${!onlyDefaultSection && html`<h3 class="home-section-title">${section.name}</h3>`}
                <div class="widget-grid">
                    ${section.widgets.map(widget => html`<${Widget} key=${widget.id} widget=${widget} Heading=${onlyDefaultSection ? "h3" : "h4"} />`)}
                </div>
            </section>`)}
        ${state.loaded && state.sections.length === 0 && !state.error && html`
            <section class="home-card home-empty">
                <h3 class="home-card-title">No widgets yet</h3>
                <p>Ask the agent in the console, for example: “add a home widget with the EUR to USD rate”.</p>
            </section>`}
        ${state.errors.length > 0 && html`
            <section class="home-card widget-problems" aria-label="Widgets that could not be read">
                <h3 class="home-card-title">Widgets with a problem</h3>
                <ul>${state.errors.map(item => html`<li><code>${item.file}</code> ${item.error}</li>`)}</ul>
            </section>`}`;
}


function draw() {

    if (container) render(html`<${Widgets} />`, container);
}


export function mountWidgets(element) {

    container = element;
    draw();
    loadWidgets();

    /* a widget file changed: read the list again (values stay cached) */
    try {
        const stream = createEventSource("/api/dashboard/stream");
        stream.onmessage = message => {
            try {
                if (JSON.parse(message.data).type === "dashboard:changed") loadWidgets();
            } catch {
                /* not ours */
            }
        };
    } catch {
        /* no EventSource: a reload still shows changes */
    }
}
