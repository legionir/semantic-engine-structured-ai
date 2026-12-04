/*
|---------------------------------------------------------------------------
| Agents: the console's agents panel (plan phase 4, items 35-41)
|---------------------------------------------------------------------------
|
| The header menu's Agents button (and its palette entry) opens every agent
| the console knows about (GET /api/agents) in three groups: the registry's
| internal agents with their full profile (item 37) and an override form
| that writes AGENT_OVERRIDES only (items 38/39, PUT/DELETE /api/agents/
| :name — agents.json untouched), each project's .agent/agents/*.md files
| with create/edit/delete through /api/projects/:id/agents (item 40) where
| every field validates before a request leaves and a 400's errors land
| next to their field (item 41), and the discussion personas, read-only at
| their model_role layer. Every row shows the model the agent executes on
| and where it comes from (item 36). Mutations reload and repaint.
*/

import { notifyError } from "./console-core.js";
import { apiFetch } from "./auth-transport.js";
import { confirmDialog } from "./operator-api.js";
import { Markdown } from "./markdown.js";
import { render } from "./dom.js";

const ui = { modal: null, body: null, data: null, view: "list", group: null, name: null, projectId: null, edit: null, projects: [], flash: null };

function node(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
}

function chip(text, extra) { return node("span", `chip${extra ? ` ${extra}` : ""}`, text); }

function action(label, className, onClick) {
    const button = node("button", className, label);
    button.type = "button";
    button.addEventListener("click", onClick);
    return button;
}

async function request(method, url, body) {
    const options = { method };
    if (body !== undefined) {
        options.headers = { "content-type": "application/json" };
        options.body = JSON.stringify(body);
    }
    const response = await apiFetch(url, options);
    const payload = await response.json().catch(() => ({}));
    return { ok: response.ok, status: response.status, payload, errors: payload.errors || null,
        error: payload.error || (response.ok ? null : `Request failed (${response.status}).`) };
}

async function reload() {
    const result = await request("GET", "/api/agents");
    if (!result.ok) throw new Error(result.error || "Agents could not be loaded.");
    ui.data = result.payload;
}

function entryOf() {
    const list = (ui.data && ui.data[ui.group]) || [];
    return list.find(entry => (entry.name || entry.id) === ui.name &&
        (ui.group !== "project" || entry.project_id === ui.projectId)) || null;
}
function subtitleText() {
    const data = ui.data || {};
    return `${(data.internal || []).length} internal · ${(data.project || []).length} project · ${(data.personas || []).length} personas`;
}
function listOf(value) { return String(value || "").split(",").map(item => item.trim()).filter(Boolean); }

function delegationText(value) {
    if (!value || typeof value !== "object") return "";
    return value.enabled
        ? `enabled · depth ${value.max_depth ?? "—"} · children ${value.max_children ?? "—"}`
        : "disabled";
}

/* item 41: the form mirrors the server's checks so a bad field never
   leaves the browser; a 400's errors land in the same slots */
export function validateProject(values, { creating = false, knownTools = [], taken = null } = {}) {
    const errors = {};
    const name = String(values.name || "").trim().toLowerCase();
    if (creating) {
        if (!/^[a-z][a-z0-9_-]{1,47}$/.test(name)) errors.name = "Use a-z, 0-9, _ or -, starting with a letter (max 48 characters).";
        else if (name === "main_agent") errors.name = "main_agent cannot be redefined by a project.";
        else if (taken && taken(name)) errors.name = taken(name);
    }
    if (!String(values.instructions || "").trim()) errors.instructions = "Instructions are required.";
    for (const tool of listOf(values.tools)) {
        if (tool !== "*" && !knownTools.includes(tool)) { errors.tools = `Unknown tool: ${tool}`; break; }
    }
    for (const tool of listOf(values.forbidden_tools)) {
        if (!knownTools.includes(tool)) { errors.forbidden_tools = `Unknown tool: ${tool}`; break; }
    }
    if (values.temperature !== "" && values.temperature != null) {
        const value = Number(values.temperature);
        if (!Number.isFinite(value) || value < 0 || value > 2) errors.temperature = "Temperature must be between 0 and 2.";
    }
    if (values.maxTurns !== "" && values.maxTurns != null) {
        const value = Number(values.maxTurns);
        if (!Number.isInteger(value) || value < 1 || value > 200) errors.maxTurns = "maxTurns must be a whole number between 1 and 200.";
    }
    return errors;
}

function messageNode() {
    const message = node("p", "agents-msg");
    if (ui.flash) {
        message.textContent = ui.flash.text;
        message.className = `agents-msg ${ui.flash.isError ? "is-error" : "is-success"}`;
        ui.flash = null;
    } else message.hidden = true;
    return message;
}

function sayInto(message, text, isError = false) {
    message.textContent = text;
    message.className = `agents-msg ${isError ? "is-error" : "is-success"}`;
    message.hidden = !text;
}

function showErrors(slots, errors) {
    let first = null;
    for (const [key, slot] of Object.entries(slots)) {
        const text = errors[key];
        slot.error.hidden = !text;
        slot.error.textContent = text || "";
        slot.wrap.classList.toggle("has-error", Boolean(text));
        if (text && !first) first = slot;
    }
    if (first) first.input.focus();
}

function field(form, key, label, { type = "text", value = "", placeholder = "", textarea = false, options = null, attrs = null } = {}) {
    const wrap = node("div", "agents-field");
    const lab = node("label", null, label);
    let input;
    if (textarea) {
        input = node("textarea");
        input.rows = 8;
    } else if (options) {
        input = node("select");
        for (const [optionValue, optionText] of options) {
            const option = node("option", null, optionText);
            option.value = optionValue;
            input.append(option);
        }
    } else {
        input = node("input");
        input.type = type;
    }
    if (value !== "" && value != null) input.value = String(value);
    input.dataset.field = key;
    if (placeholder) input.placeholder = placeholder;
    for (const [name, attrValue] of Object.entries(attrs || {})) input.setAttribute(name, attrValue);
    const error = node("span", "agents-field-error");
    error.hidden = true;
    lab.append(input);
    wrap.append(lab, error);
    form.append(wrap);
    return { input, error, wrap };
}
function valuesOf(slots) {
    const values = {};
    for (const [key, slot] of Object.entries(slots)) values[key] = slot.input.value;
    return values;
}

async function afterMutation(text, view) {
    try {
        await reload();
    } catch (error) {
        notifyError(error.message);
    }
    if (ui.modal) ui.modal.setSubtitle(subtitleText());
    ui.flash = { text, isError: false };
    ui.view = view;
    paint();
}
function renderList(body) {
    const data = ui.data || {};
    const message = messageNode();
    const wrap = node("div", "agents-list-view");
    for (const [group, title, entries] of [
        ["internal", "Internal agents", data.internal || []],
        ["project", "Project agents", data.project || []],
        ["personas", "Discussion personas", data.personas || []]
    ]) {
        const section = node("section", "agents-group");
        const head = node("div", "agents-group-head");
        head.append(node("h3", "agents-group-title", `${title} · ${entries.length}`));
        if (group === "project") {
            head.append(action("New project agent", "ghost agents-new", async () => {
                try {
                    const result = await request("GET", "/api/projects");
                    if (!result.ok) throw new Error(result.error);
                    ui.projects = (result.payload && result.payload.projects) || [];
                    ui.edit = { mode: "create" };
                    ui.view = "project-form";
                    paint();
                } catch (error) {
                    sayInto(message, error.message, true);
                }
            }));
        }
        section.append(head);
        const list = node("ul", "agents-list");
        if (!entries.length) list.append(node("li", "empty", "None visible to this token."));
        for (const entry of entries) list.append(rowFor(group, entry));
        section.append(list);
        wrap.append(section);
    }
    body.replaceChildren(message, wrap);
}

function rowFor(group, entry) {
    const key = entry.name || entry.id;
    const row = node("li", "agent-row");
    row.dataset.agent = key;
    row.setAttribute("role", "button");
    row.tabIndex = 0;
    const open = () => {
        ui.view = "detail";
        ui.group = group;
        ui.name = key;
        ui.projectId = entry.project_id || null;
        paint();
    };
    row.addEventListener("click", open);
    row.addEventListener("keydown", event => {
        if (event.key === "Enter" || event.key === " ") { event.preventDefault(); open(); }
    });
    row.append(
        node("span", "agent-name", key),
        chip(group === "personas" ? "persona" : entry.kind, "agent-kind"),
        chip(entry.layer || entry.model_role || "—", "agent-layer"),
        node("span", "agent-model", entry.effective_model || "—"),
        chip(entry.model_source || "—", "agent-source")
    );
    if (entry.override) row.append(chip("override", "agent-override"));
    return row;
}

function detailFields(group, entry, add) {
    add("name", "Name", entry.name || entry.id);
    add("kind", "Kind", group === "personas" ? "persona" : entry.kind);
    add("layer", "Layer", entry.layer || entry.model_role);
    add("description", "Description", entry.description);
    if (group === "personas") {
        add("id", "ID", entry.id);
        add("model_role", "Model role", entry.model_role);
    } else {
        add("persona", "Persona", entry.persona);
        add("delegation", "Delegation", entry.delegation ? delegationText(entry.delegation) : "");
        add("tools", "Tools", listOf(entry.tools).join(", "));
        add("forbidden_tools", "Forbidden tools", listOf(entry.forbidden_tools).join(", "));
        add("skills", "Skills", listOf(entry.skills).join(", "));
        add("maxTurns", "maxTurns", entry.maxTurns);
        add("temperature", "Temperature", entry.temperature);
        add("model", "Model", entry.model);
        add("override", "Override", entry.override ? JSON.stringify(entry.override) : "");
    }
    add("effective_model", "Effective model", entry.effective_model);
    add("model_source", "Model source", entry.model_source);
    if (entry.project_id) add("project", "Project", `${entry.project_name} (${entry.project_id})`);
}

function renderDetail(body) {
    const entry = entryOf();
    if (!entry) {
        ui.view = "list";
        renderList(body);
        return;
    }
    const group = ui.group;
    const message = messageNode();
    const head = node("div", "agents-detail-head");
    head.append(
        action("← All agents", "ghost agents-back", () => { ui.view = "list"; paint(); }),
        node("h3", "agents-detail-title", entry.name || entry.id),
        chip(group === "personas" ? "persona" : entry.kind, "agent-kind"),
        chip(entry.layer || entry.model_role || "—", "agent-layer")
    );
    const fields = node("dl", "agents-fields");
    detailFields(group, entry, (key, label, value) => {
        fields.append(node("dt", null, label));
        const dd = node("dd", null, value === null || value === undefined || value === "" ? "—" : String(value));
        dd.dataset.field = key;
        fields.append(dd);
    });
    const mdTitle = node("h4", "agents-md-title", "Instructions");
    const md = node("div", "agents-md");
    md.dataset.field = "instructions";
    if (entry.instructions) render(Markdown({ text: entry.instructions, class: "agents-md-content" }), md);
    else md.append(node("p", "muted", "No instructions."));

    const actions = node("div", "agents-actions");
    if (group === "internal") {
        actions.append(
            action("Edit override", "agents-edit", () => { ui.view = "override-form"; paint(); }),
            action("Reset to default", "ghost agents-reset", async () => {
                const sure = await confirmDialog(
                    `Remove the override on ${entry.name}? It runs on its default model and temperature again.`,
                    { title: "Reset override", confirmLabel: "Reset" });
                if (!sure) return;
                const result = await request("DELETE", `/api/agents/${encodeURIComponent(entry.name)}`);
                if (!result.ok) return sayInto(message, result.status === 403
                    ? "Resetting an internal override needs the admin token." : result.error, true);
                await afterMutation(`${entry.name} runs on its default again.`, "detail");
            })
        );
    } else if (group === "project") {
        actions.append(
            action("Edit", "agents-edit", () => { ui.edit = { mode: "edit" }; ui.view = "project-form"; paint(); }),
            action("Delete", "danger agents-delete", async () => {
                const sure = await confirmDialog(
                    `Delete the project agent "${entry.name}"? Its markdown file is removed from the project.`,
                    { title: "Delete agent", confirmLabel: "Delete", confirmClass: "danger" });
                if (!sure) return;
                const result = await request("DELETE",
                    `/api/projects/${encodeURIComponent(entry.project_id)}/agents/${encodeURIComponent(entry.name)}`);
                if (!result.ok) return sayInto(message, result.error, true);
                await afterMutation(`Deleted ${entry.name}.`, "list");
            })
        );
    }
    body.replaceChildren(head, message, fields, mdTitle, md, actions);
}

function renderOverrideForm(body) {
    const entry = entryOf();
    if (!entry) {
        ui.view = "list";
        renderList(body);
        return;
    }
    const message = messageNode();
    const title = node("h4", "agents-form-title", `Override ${entry.name}`);
    const form = node("form", "agents-form");
    form.addEventListener("submit", event => event.preventDefault());
    const slots = {
        model: field(form, "model", "Model", {
            value: entry.override && entry.override.model != null ? entry.override.model : "",
            placeholder: `default: ${entry.effective_model || "—"}`
        }),
        temperature: field(form, "temperature", "Temperature", {
            type: "number",
            value: entry.override && entry.override.temperature != null ? entry.override.temperature : "",
            placeholder: `default: ${entry.temperature != null ? entry.temperature : "—"}`,
            attrs: { min: "0", max: "2", step: "0.1" }
        })
    };
    const hint = node("p", "muted agents-hint", "Saved to AGENT_OVERRIDES for this agent only. Empty fields fall back to the default; agents.json is never touched.");
    const save = action("Save override", "agents-save", async () => {
        const values = valuesOf(slots);
        const errors = {};
        if (values.temperature !== "") {
            const value = Number(values.temperature);
            if (!Number.isFinite(value) || value < 0 || value > 2) errors.temperature = "Temperature must be between 0 and 2.";
        }
        showErrors(slots, errors);
        if (Object.keys(errors).length) return;
        save.disabled = true;
        const result = await request("PUT", `/api/agents/${encodeURIComponent(entry.name)}`, {
            model: values.model.trim(), temperature: values.temperature
        });
        save.disabled = false;
        if (!result.ok) {
            if (result.errors) showErrors(slots, result.errors);
            else sayInto(message, result.status === 403 ? "Editing an internal override needs the admin token." : result.error, true);
            return;
        }
        await afterMutation(`Override saved for ${entry.name}.`, "detail");
    });
    const actions = node("div", "agents-actions");
    actions.append(save, action("Back", "ghost agents-cancel", () => { ui.view = "detail"; paint(); }));
    body.replaceChildren(message, title, form, hint, actions);
}

function renderProjectForm(body) {
    const creating = Boolean(ui.edit && ui.edit.mode === "create");
    const entry = creating ? null : entryOf();
    if (!creating && !entry) {
        ui.view = "list";
        renderList(body);
        return;
    }
    const message = messageNode();
    const title = node("h4", "agents-form-title",
        creating ? "New project agent" : `Edit ${entry.project_name || entry.project_id} / ${entry.name}`);
    const form = node("form", "agents-form");
    form.addEventListener("submit", event => event.preventDefault());
    const slots = {};
    if (creating) {
        if (!ui.projects.length) {
            body.replaceChildren(message, title, node("p", "muted", "No projects visible to this token."),
                node("div", "agents-actions", action("Back", "ghost agents-cancel", () => { ui.view = "list"; paint(); })));
            return;
        }
        slots.project = field(form, "project", "Project", {
            options: ui.projects.map(project => [project.id, `${project.name} (${project.id})`])
        });
        slots.name = field(form, "name", "Name", { placeholder: "e.g. reviewer" });
    }
    slots.description = field(form, "description", "Description", { value: entry ? entry.description : "" });
    slots.model = field(form, "model", "Model", { value: entry ? entry.model : "", placeholder: "default layer model" });
    slots.temperature = field(form, "temperature", "Temperature", {
        type: "number", value: entry && entry.temperature != null ? entry.temperature : "",
        placeholder: "default", attrs: { min: "0", max: "2", step: "0.1" }
    });
    slots.maxTurns = field(form, "maxTurns", "maxTurns", {
        type: "number", value: entry && entry.maxTurns != null ? entry.maxTurns : "",
        placeholder: "default", attrs: { min: "1", max: "200", step: "1" }
    });
    slots.tools = field(form, "tools", "Tools", { value: entry ? listOf(entry.tools).join(", ") : "", placeholder: "comma-separated" });
    slots.forbidden_tools = field(form, "forbidden_tools", "Forbidden tools", { value: entry ? listOf(entry.forbidden_tools).join(", ") : "", placeholder: "comma-separated" });
    slots.skills = field(form, "skills", "Skills", { value: entry ? listOf(entry.skills).join(", ") : "", placeholder: "comma-separated" });
    slots.instructions = field(form, "instructions", "Instructions", { textarea: true, value: entry ? entry.instructions : "" });
    const save = action(creating ? "Create" : "Save", "agents-save", async () => {
        const values = valuesOf(slots);
        const errors = validateProject(values, {
            creating,
            knownTools: ((ui.data || {}).known || {}).tools || [],
            taken: creating ? name => {
                if (((ui.data || {}).internal || []).some(agent => agent.name === name)) {
                    return "An internal agent with this name already exists.";
                }
                if (((ui.data || {}).project || []).some(agent => agent.name === name && agent.project_id === values.project)) {
                    return "A project agent with this name already exists.";
                }
                return null;
            } : null
        });
        showErrors(slots, errors);
        if (Object.keys(errors).length) return;
        const payload = { ...values };
        delete payload.project;
        if (creating) payload.name = String(values.name).trim().toLowerCase();
        const url = creating
            ? `/api/projects/${encodeURIComponent(values.project)}/agents`
            : `/api/projects/${encodeURIComponent(entry.project_id)}/agents/${encodeURIComponent(entry.name)}`;
        save.disabled = true;
        const result = await request(creating ? "POST" : "PUT", url, payload);
        save.disabled = false;
        if (!result.ok) {
            if (result.errors) showErrors(slots, result.errors);
            else sayInto(message, result.error, true);
            return;
        }
        await afterMutation(creating ? `Created ${payload.name}.` : `Saved ${entry.name}.`, creating ? "list" : "detail");
    });
    const actions = node("div", "agents-actions");
    actions.append(save, action("Cancel", "ghost agents-cancel", () => { ui.view = creating ? "list" : "detail"; paint(); }));
    body.replaceChildren(message, title, form, actions);
    const first = form.querySelector("input, select, textarea");
    if (first) setTimeout(() => first.focus(), 20);
}

function paint() {
    const body = ui.body;
    if (!body) return;
    if (ui.view === "detail") renderDetail(body);
    else if (ui.view === "override-form") renderOverrideForm(body);
    else if (ui.view === "project-form") renderProjectForm(body);
    else renderList(body);
}

export async function openAgentsModal() {

    if (ui.modal && ui.modal.isOpen()) return ui.modal;

    try {
        await reload();
    } catch (error) {
        notifyError(error.message);
        return null;
    }

    const body = node("div", "agents-body");
    Object.assign(ui, { body, view: "list", group: null, name: null, projectId: null, edit: null, projects: [], flash: null });
    const handle = Modal.open({
        title: "Agents",
        subtitle: subtitleText(),
        size: "large",
        className: "agents-modal",
        body,
        onClose: () => {
            if (ui.modal === handle) {
                ui.modal = null;
                ui.body = null;
            }
        }
    });
    ui.modal = handle;
    paint();
    return handle;
}

export const agentsActions = { ui, validateProject, subtitleText, entryOf };
