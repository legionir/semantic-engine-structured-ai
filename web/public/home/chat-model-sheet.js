/*
|--------------------------------------------------------------------------
| Home chat: model sheet (HC-1, HC-8)
|--------------------------------------------------------------------------
|
| The model picker used to be a native <select> inside the composer row,
| which left the message box about 70px wide on a 360px phone. It is now
| a chip in the chat header that opens this sheet: a search box (the
| Projects tab's home-search) over "Auto" and one group per provider,
| each row saving `prefix/model`. A saved choice no group lists stays at
| the top, marked "⚠" (a bare one is shown but not pickable); a provider whose list failed says so; Enter picks
| the first row still shown; Back or Escape closes (createSheet).
|--------------------------------------------------------------------------
*/

import { createSheet } from "../ui/sheet.js";
import { listRow } from "../ui/list-row.js";
import { icon } from "../ui/icon.js";
import { modelValue, checkModelChoice, strayLabel } from "./chat-models.js";
import { modelErrorText } from "../ui/model-errors.js";


/* the chip's text: the last path segment, the full value in its title */
export function shortModel(value) {

    const text = String(value || "");

    if (!text) return "Auto";

    return text.slice(text.lastIndexOf("/") + 1) || text;
}


function heading(text) {

    const node = document.createElement("h3");
    node.className = "chat-sheet-group";
    node.textContent = text;

    return node;
}


export function openModelSheet({ model, groups, error = null, onPick, onRefresh, trigger }) {

    /* PROV-1: only a provider's group (a prefix) offers rows, so a row
       always saves `prefix/model` — never a bare name */
    const listed = (groups || []).filter(group => group.prefix && (group.models || []).length > 0);
    const failed = (groups || []).filter(group => (group.models || []).length === 0 && group.error);
    const known = new Set(listed.flatMap(group => group.models.map(name => modelValue(group, name))));
    const check = model && groups ? checkModelChoice(model, groups) : null;

    let acted = false;
    let sheet = null;

    const pick = async value => {
        if (acted) return;
        acted = true;
        await sheet.close();
        onPick(value);
    };

    async function refreshNow() {
        if (acted || !onRefresh) return;
        acted = true;
        await sheet.close();
        onRefresh();
    }

    const row = (title, value, subtitle = "") => {
        const item = listRow({ title, subtitle, onClick: () => pick(value) });
        item.dataset.value = value;
        item.title = value || "Auto";
        if (value === model) {
            const mark = document.createElement("span");
            mark.className = "s-row-current";
            mark.append(icon("check"));
            (item.querySelector(".s-row-trailing") || item).append(mark);
            item.setAttribute("aria-current", "true");
        }
        return item;
    };

    const body = document.createElement("div");
    body.className = "chat-sheet chat-model-sheet";

    const search = document.createElement("input");
    search.type = "search";
    search.className = "home-search chat-sheet-search";
    search.placeholder = "Search models";
    search.setAttribute("aria-label", "Search models");
    body.append(search);

    const list = document.createElement("div");
    list.className = "chat-sheet-list";
    body.append(list);

    if (model && !known.has(model)) {
        const label = check && check.status === "stray" ? strayLabel(check) : `⚠ ${model} (not in any provider)`;
        /* a bare value (no provider prefix) is shown, never offered again:
           picking it would save it bare */
        const bare = !(check && check.reason === "unlisted");
        const stray = bare ? listRow({ title: label, subtitle: "Choose a model below" }) : row(label, model);
        stray.dataset.value = model;
        stray.classList.add("chat-model-stray");
        if (bare) {
            stray.classList.add("is-bare");
            stray.setAttribute("aria-disabled", "true");
        }
        list.append(stray);
    }

    list.append(row("Auto", "", "The endpoint's own model"));

    for (const group of listed) {
        list.append(heading(group.name));
        for (const name of group.models) list.append(row(name, modelValue(group, name)));
    }

    /* C3-3: how the list stands — loading, the whole request failed,
       one provider failed, or no provider at all — each says what to do */
    const retry = () => {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "chat-model-retry";
        button.textContent = "Retry";
        button.addEventListener("click", refreshNow);
        return button;
    };
    const status = (className, text, withRetry) => {
        const note = document.createElement("div");
        note.className = `home-muted ${className}`;
        note.setAttribute("role", className === "chat-model-loading" ? "status" : "alert");
        const line = document.createElement("p");
        line.textContent = text;
        note.append(line);
        if (withRetry && onRefresh) note.append(retry());
        return note;
    };

    if (error) {
        list.prepend(status("chat-model-error", modelErrorText(error.message, error.kind), true));
    } else if (groups === null || groups === undefined) {
        list.append(status("chat-model-loading", "Loading models…", false));
    } else if (!groups.some(group => group.prefix)) {
        list.append(status("chat-model-empty", "No provider is configured yet — add one in LLM Settings.", false));
    }

    for (const group of failed) {
        list.append(status("chat-model-failed", modelErrorText(group.error, group.error_kind, `${group.name}: the model list could not be loaded`), true));
    }

    const empty = document.createElement("p");
    empty.className = "home-muted chat-sheet-empty";
    empty.textContent = "No model matches.";
    empty.hidden = true;
    list.append(empty);

    if (onRefresh) {
        const refresh = document.createElement("button");
        refresh.type = "button";
        refresh.className = "chat-model-refresh";
        refresh.textContent = "Refresh model list";
        refresh.addEventListener("click", refreshNow);
        body.append(refresh);
    }

    const rows = () => [...list.querySelectorAll(".s-row")];

    search.addEventListener("input", () => {
        const words = search.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
        for (const item of rows()) {
            const text = `${item.dataset.value} ${item.textContent}`.toLowerCase();
            item.hidden = words.length > 0 && !words.every(word => text.includes(word));
        }
        for (const node of list.querySelectorAll(".chat-sheet-group")) {
            let next = node.nextElementSibling;
            let shown = false;
            while (next && next.classList.contains("s-row")) {
                if (!next.hidden) shown = true;
                next = next.nextElementSibling;
            }
            node.hidden = !shown;
        }
        empty.hidden = rows().some(item => !item.hidden);
    });

    search.addEventListener("keydown", event => {
        if (event.key !== "Enter") return;
        event.preventDefault();
        const first = rows().find(item => !item.hidden && !item.classList.contains("is-bare"));
        if (first) pick(first.dataset.value);
    });

    sheet = createSheet({ title: "Model", content: body, trigger, label: "Model" });
    sheet.open();

    return sheet;
}
