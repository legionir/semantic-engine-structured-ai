/*
|--------------------------------------------------------------------------
| Skills: the `/skill` command and the skill manager
|--------------------------------------------------------------------------
|
| Every skill the runtime can load (GET /api/skills): the registry, the
| runtime's own, the operator's, the project's and the shipped libraries.
|
|   /skill <name> [message]   sends the message with that skill's complete
|                             text; the turn carries no skill list. Any
|                             skill works, sent to the AI or not.
|   /skill  (or Skills menu)  opens the manager: search every skill and
|                             choose which ones are sent to the AI in the
|                             prompt's skill index (PUT /api/skills/prompt).
|
| G6-4: the manager heads with the active count and a bar of the prompt
| budget the index uses; chips filter; each row is 60px with a 44px switch;
| Restore recommended puts the shipped selection back.
*/

import { state, touch } from "./store.js";
import { el } from "./console-core.js";
import { apiFetch } from "./auth-transport.js";
import { writeTaskDraft } from "./composer-controller.js";
import { notify, isNetworkError } from "../ui/notify.js";
import { openDialog } from "./dialog.js";


let cache = { key: null, at: 0, data: null, pending: null };
let modalRequest = 0;
const ui = { modal: null, query: "", filter: "all" };


function projectKey() {

    return state.currentProjectId || "";
}


export async function loadSkills({ force = false } = {}) {

    const key = projectKey();

    if (!force && cache.data && cache.key === key && Date.now() - cache.at < state.skillsCacheMs) {
        return cache.data;
    }

    if (!force && cache.pending && cache.key === key) return cache.pending;

    const params = key ? `?projectId=${encodeURIComponent(key)}` : "";

    const entry = { key, at: 0, data: null, pending: null };
    cache = entry;
    entry.pending = apiFetch(`/api/skills${params}`)
        .then(async response => {
            const payload = await response.json().catch(() => ({}));
            if (!response.ok) throw new Error(payload.error || `Skills could not be loaded (${response.status}).`);
            entry.data = payload;
            entry.at = Date.now();
            return payload;
        })
        .finally(() => { entry.pending = null; });

    return entry.pending;
}


/* name prefix first, then name substring, then description */
export function rankSkills(skills, query, limit = 30) {

    const wanted = String(query || "").trim().toLowerCase();
    const scored = [];

    for (const skill of skills || []) {
        const name = skill.name.toLowerCase();
        const at = name.indexOf(wanted);
        const rank = !wanted ? (skill.prompt_enabled ? 0 : 1)
            : at === 0 ? 0
            : at > 0 ? 1
            : String(skill.description || "").toLowerCase().includes(wanted) ? 2
            : -1;
        if (rank >= 0) scored.push({ rank, skill });
    }

    scored.sort((a, b) => a.rank - b.rank || a.skill.name.localeCompare(b.skill.name));

    return scored.slice(0, limit).map(entry => entry.skill);
}


/* items for the composer's completion list after "/skill " */
export async function matchSkillItems(query) {

    const key = projectKey();
    const navigation = state.projectNavigation;
    const data = await loadSkills();
    if (projectKey() !== key || state.projectNavigation !== navigation) return [];

    return rankSkills(data.skills, query).map(skill => ({
        type: "skill",
        path: skill.name,
        description: shortText(skill.description, 90)
    }));
}


function shortText(text, limit) {

    const value = String(text || "").replace(/\s+/g, " ").trim();

    return value.length > limit ? `${value.slice(0, limit - 1)}…` : value;
}


function useSkill(name) {

    const field = el("task");
    if (!field) return;

    const rest = field.value.replace(/^\/skills?(\s+\S*)?\s*/i, "");
    field.value = `/skill ${name} ${rest}`;
    field.setSelectionRange(field.value.length, field.value.length);
    writeTaskDraft(field.value);
    touch("composer");
    field.focus();
}


/* the `/skill` slash command; submit(task) sends a task like the composer */
export function skillSlashCommand({ submit }) {

    return {
        name: "skill",
        aliases: ["skills"],
        description: "Send a message with one skill's full text attached (no args: browse skills)",
        usage: "/skill <name> [message]",
        category: "Tools",
        acceptsArgs: true,
        execute: async args => {
            /* the message keeps its line breaks */
            const [, name = "", message = ""] = /^(\S*)\s*([\s\S]*)$/.exec(String(args || "").trim()) || [];
            if (!name) {
                await openSkillsModal();
                return { preserveInput: true };
            }
            const key = projectKey();
            const navigation = state.projectNavigation;
            const data = await loadSkills();
            if (key !== projectKey() || navigation !== state.projectNavigation) return { preserveInput: true };
            if (!data.skills.some(skill => skill.name === name)) {
                throw new Error(`Unknown skill "${name}". Type /skill to browse every skill.`);
            }
            const sent = await submit(`/skill ${name}${message ? ` ${message}` : ""}`);
            return sent === false ? { preserveInput: true } : { sent: true };
        }
    };
}


function node(tag, className, text) {

    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
}


function visible(skills) {

    const ranked = ui.query ? rankSkills(skills, ui.query, skills.length) : [...skills];

    return ranked.filter(skill =>
        ui.filter === "all" ||
        (ui.filter === "enabled" && skill.prompt_enabled) ||
        (ui.filter === "recommended" && skill.recommended) ||
        (ui.filter === "library" && skill.origin === "library") ||
        (ui.filter === "own" && skill.origin !== "library"));
}


function summaryText(data) {

    const prompt = data.prompt || {};
    const namesOnly = prompt.names_only ? ` · ${prompt.names_only} by name only (over budget)` : "";

    return `${prompt.enabled} of ${data.skills.length} skills sent to the AI · index ${prompt.index_chars} / ${prompt.max_chars} chars${namesOnly}`;
}


async function toggle(skill, enabled, message) {

    const response = await apiFetch("/api/skills/prompt", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: skill.name, enabled })
    });
    const payload = await response.json().catch(() => ({}));

    if (!response.ok) {
        message(response.status === 403 ? "Changing which skills are sent to the AI needs the admin token." : payload.error || `Failed (${response.status}).`, true);
        return false;
    }

    return true;
}


function skillRow(skill, { onToggle, onUse }) {

    const row = node("li", `skill-row${skill.prompt_enabled ? " is-enabled" : ""}`);
    row.dataset.skill = skill.name;

    const head = node("div", "skill-row-head");
    const label = node("span", "skill-toggle");
    const box = node("button", "toggle skill-enabled");
    box.type = "button";
    box.setAttribute("role", "switch");
    box.setAttribute("aria-checked", skill.prompt_enabled ? "true" : "false");
    box.title = "Send this skill to the AI in the skill index";
    box.setAttribute("aria-label", `Send ${skill.name} to the AI`);
    box.append(node("span", "toggle-knob"));
    box.querySelector(".toggle-knob").setAttribute("aria-hidden", "true");
    box.addEventListener("click", () => onToggle(skill, box.getAttribute("aria-checked") !== "true", box));
    label.append(node("span", "skill-name", skill.name));
    head.append(label);

    for (const badge of [skill.kind, skill.library || skill.origin, skill.recommended ? "recommended" : null].filter(Boolean)) {
        head.append(node("span", "chip skill-badge", badge));
    }

    const use = node("button", "ghost skill-use-btn", "Use");
    use.type = "button";
    use.title = `Put /skill ${skill.name} in the composer`;
    use.addEventListener("click", () => onUse(skill));
    head.append(use, box);

    row.append(head, node("p", "skill-desc", shortText(skill.description, 260)));

    return row;
}


const FILTERS = Object.freeze([
    ["all", "All"], ["enabled", "Sent to AI"], ["recommended", "Recommended"], ["own", "Built-in & project"], ["library", "Library"]
]);


/* the active count and the share of the prompt budget the index uses */
function paintStats(stats, data) {

    const prompt = data.prompt || {};
    const max = Number(prompt.max_chars) || 0;
    const used = Number(prompt.index_chars) || 0;
    const percent = max > 0 ? Math.min(100, Math.round((used / max) * 100)) : 0;

    const count = node("div", "skills-active");
    count.append(node("strong", "skills-active-count", String(prompt.enabled ?? 0)), node("span", "muted", ` active of ${data.skills.length}`));

    const budget = node("div", `skills-budget${prompt.names_only ? " is-over" : ""}`);
    const bar = node("progress", "skills-budget-bar");
    bar.max = 100;
    bar.value = percent;
    bar.setAttribute("aria-label", "Prompt budget used by the skill index");
    budget.append(node("span", "skills-budget-label muted", `Prompt budget ${percent}%${prompt.names_only ? " · over: some by name only" : ""}`), bar);

    stats.replaceChildren(count, budget);
}


function renderBody(body, data, handle, sameProject) {
    let renderRequest = 0;
    const current = () => sameProject() && ui.modal === handle && handle.isOpen();

    const search = node("input", "skills-search");
    search.type = "search";
    search.placeholder = "Search every skill…";
    search.setAttribute("aria-label", "Search skills");
    search.value = ui.query;

    const filter = node("div", "skills-filter");
    filter.setAttribute("role", "radiogroup");
    filter.setAttribute("aria-label", "Show");
    const paintChips = () => {
        for (const chip of filter.children) {
            const on = chip.dataset.value === ui.filter;
            chip.classList.toggle("active", on);
            chip.setAttribute("aria-checked", on ? "true" : "false");
        }
    };
    for (const [value, text] of FILTERS) {
        const chip = node("button", "chip skills-chip", text);
        chip.type = "button";
        chip.setAttribute("role", "radio");
        chip.dataset.value = value;
        chip.addEventListener("click", () => {
            ui.filter = value;
            paintChips();
            paint();
        });
        filter.append(chip);
    }
    paintChips();

    const reset = node("button", "ghost skills-reset-btn", "Restore recommended");
    reset.type = "button";

    const stats = node("div", "skills-stats");
    const summary = node("p", "muted skills-summary", summaryText(data));
    const message = node("p", "skills-msg");
    message.hidden = true;
    const list = node("ul", "skills-list");

    const say = (text, isError = false) => {
        message.textContent = text;
        message.className = `skills-msg ${isError ? "is-error" : "is-success"}`;
        message.hidden = !text;
    };

    const refresh = async () => {
        if (!current()) return;
        const request = ++renderRequest;
        const next = await loadSkills({ force: true });
        if (!current() || request !== renderRequest) return;
        data = next;
        summary.textContent = summaryText(data);
        paintStats(stats, data);
        paint();
    };

    const onToggle = async (skill, enabled, box) => {
        if (!current()) return;
        box.disabled = true;
        box.setAttribute("aria-checked", enabled ? "true" : "false");
        const ok = await toggle(skill, enabled, say);
        if (!ok) box.setAttribute("aria-checked", enabled ? "false" : "true");
        box.disabled = false;
        if (ok) {
            say(`${skill.name} ${enabled ? "is sent" : "is no longer sent"} to the AI.`);
            await refresh();
        }
    };

    const onUse = skill => {
        if (!current()) return;
        useSkill(skill.name);
        handle.close("used");
    };

    function paint() {
        const shown = visible(data.skills);
        list.replaceChildren(...shown.map(skill => skillRow(skill, { onToggle, onUse })));
        if (shown.length === 0) list.append(node("li", "empty", "No skill matches."));
    }

    search.addEventListener("input", () => {
        ui.query = search.value;
        paint();
    });

    reset.addEventListener("click", async () => {
        if (!current()) return;
        const response = await apiFetch("/api/skills/prompt/reset", { method: "POST" });
        if (!response.ok) {
            say(response.status === 403 ? "Resetting the selection needs the admin token." : `Reset failed (${response.status}).`, true);
            return;
        }
        say("Back to the recommended skills.");
        await refresh();
    });

    const head = node("div", "skills-modal-head");
    head.append(search, reset);
    paintStats(stats, data);

    const hint = node("p", "muted skills-hint", "Checked skills are listed to the AI in every request. Any skill — checked or not — can be attached to one message with /skill <name> <message>.");

    body.replaceChildren(stats, head, filter, summary, hint, message, list);
    paint();
    setTimeout(() => search.focus(), 20);
}


export async function openSkillsModal() {

    if (ui.modal && ui.modal.isOpen()) return ui.modal;

    const key = projectKey();
    const navigation = state.projectNavigation;
    const request = ++modalRequest;
    const current = () => request === modalRequest && projectKey() === key && state.projectNavigation === navigation;
    let data;

    try {
        data = await loadSkills({ force: true });
    } catch (error) {
        if (current()) notify(error.message, { retry: isNetworkError(error) ? openSkillsModal : null });
        return null;
    }

    if (!current()) return null;
    const body = node("div", "skills-body");

    const handle = openDialog({
        title: "Skills",
        subtitle: `${data.skills.length} skills · ${(data.libraries || []).map(library => `${library.title}: ${library.skills}`).join(" · ")}`,
        size: "medium",
        className: "skills-modal",
        body,
        onClose: () => {
            if (ui.modal === handle) ui.modal = null;
        }
    });

    ui.modal = handle;
    renderBody(body, data, handle, current);

    return handle;
}


export const skillsActions = { rankSkills, useSkill, summaryText, visible, ui, get cache() { return cache; } };
