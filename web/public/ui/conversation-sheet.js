/*
|--------------------------------------------------------------------------
| Conversation sheet (F1-5 / C3-9)
|--------------------------------------------------------------------------
|
| One sheet for every list of conversations: Home's chats and the
| Console's conversation switcher. Rows are grouped under headings, a
| search filters them, and an optional New button sits beside it.
|
| With `onDelete`, a row swiped left (or Delete on the keyboard) leaves
| the list at once and a toast offers Undo; the delete itself runs only
| when the toast expires, so Undo needs nothing from the server.
| With `onRename`, a long press on a row (or the context menu, or F2)
| turns its title into a field: Enter saves, Escape keeps the old name.
|
| A row acts only after the sheet has closed and popped its history
| entry, so what it opens next is not undone by the sheet's late popstate.
|--------------------------------------------------------------------------
*/

import { createSheet } from "./sheet.js";
import { listRow } from "./list-row.js";
import { icon } from "./icon.js";
import { showToast } from "./toast.js";


/* ids whose delete waits on its Undo: hidden from every list until then */
const pendingDeletes = new Map();


export function isDeletePending(id) {

    return pendingDeletes.has(id);
}


/*
| Hides `id` now and runs `commit` once the Undo toast has expired;
| Undo calls `restore` instead. Returns the toast handle.
*/
export function deleteWithUndo({ id, message, commit, restore, duration = 5000 }) {

    const timer = setTimeout(() => {
        pendingDeletes.delete(id);
        void commit();
    }, duration);

    pendingDeletes.set(id, timer);

    return showToast({
        message,
        actionLabel: "Undo",
        duration,
        onAction: () => {
            clearTimeout(pendingDeletes.get(id));
            pendingDeletes.delete(id);
            if (restore) restore();
        }
    });
}


/* swipe left past this share of the row's width (or 72px) deletes it */
function swipeThreshold(row) {

    return Math.max(72, (row.offsetWidth || 0) * 0.35);
}


function wireGestures(item, row, { entry, onDelete, onRename, longPressMs }) {

    let start = null;
    let pressTimer = null;
    let swiping = false;
    let suppressClick = false;

    const cancelPress = () => { clearTimeout(pressTimer); pressTimer = null; };

    const reset = () => {
        row.style.transform = "";
        item.classList.remove("is-swiping");
    };

    row.addEventListener("pointerdown", event => {
        if (event.button !== undefined && event.button !== 0) return;
        start = { x: event.clientX || 0, y: event.clientY || 0 };
        swiping = false;
        if (onRename) {
            pressTimer = setTimeout(() => {
                pressTimer = null;
                suppressClick = true;
                startRename();
            }, longPressMs);
        }
    });

    row.addEventListener("pointermove", event => {
        if (!start) return;
        const dx = (event.clientX || 0) - start.x;
        const dy = (event.clientY || 0) - start.y;
        if (Math.abs(dx) > 10 || Math.abs(dy) > 10) cancelPress();
        if (!onDelete) return;
        if (!swiping && dx < -10 && Math.abs(dx) > Math.abs(dy)) {
            swiping = true;
            item.classList.add("is-swiping");
        }
        if (swiping) row.style.transform = `translateX(${Math.min(0, dx)}px)`;
    });

    const end = event => {
        cancelPress();
        if (!start) return;
        const dx = (event.clientX || 0) - start.x;
        start = null;
        if (!swiping) return;
        swiping = false;
        suppressClick = true;
        if (event.type === "pointerup" && -dx >= swipeThreshold(row)) remove();
        else reset();
    };

    row.addEventListener("pointerup", end);
    row.addEventListener("pointercancel", end);

    /* the click that ends a swipe or a long press is not a pick */
    row.addEventListener("click", event => {
        if (!suppressClick) return;
        suppressClick = false;
        event.stopImmediatePropagation();
        event.preventDefault();
    }, true);

    /* a long press on Android, a right click on a desktop */
    row.addEventListener("contextmenu", event => {
        if (!onRename) return;
        event.preventDefault();
        cancelPress();
        startRename();
    });

    row.addEventListener("keydown", event => {
        if (onDelete && (event.key === "Delete" || event.key === "Backspace")) {
            event.preventDefault();
            remove();
        } else if (onRename && event.key === "F2") {
            event.preventDefault();
            startRename();
        }
    });

    function remove() {
        reset();
        item.hidden = true;
        item.classList.add("is-deleted");
        onDelete(entry, { restore: () => { item.hidden = false; item.classList.remove("is-deleted"); } });
    }

    function startRename() {

        if (item.querySelector(".chat-sheet-rename")) return;

        const form = document.createElement("form");
        form.className = "chat-sheet-rename";

        const input = document.createElement("input");
        input.type = "text";
        input.className = "chat-sheet-rename-input";
        input.value = entry.title || "";
        input.maxLength = 120;
        input.setAttribute("aria-label", `Rename ${entry.title || "conversation"}`);
        const saveButton = document.createElement("button");
        saveButton.type = "submit";
        saveButton.className = "chat-sheet-rename-save s-btn";
        saveButton.textContent = "Save";
        form.append(input, saveButton);

        let done = false;

        const finish = async save => {
            if (done) return;
            done = true;
            const title = input.value.replace(/\s+/g, " ").trim();
            form.remove();
            row.hidden = false;
            row.focus?.();
            if (!save || !title || title === entry.title) return;
            const heading = row.querySelector(".s-row-title");
            const previous = entry.title;
            entry.title = title;
            if (heading) heading.textContent = title;
            try {
                await onRename(entry, title);
            } catch {
                entry.title = previous;
                if (heading) heading.textContent = previous;
            }
        };

        form.addEventListener("submit", event => { event.preventDefault(); void finish(true); });
        form.addEventListener("keydown", event => {
            /* Escape cancels the rename, not the whole sheet */
            if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); void finish(false); }
        });

        row.hidden = true;
        item.append(form);
        input.focus();
        input.select?.();
    }

    return { startRename, remove };
}


function rowFor(entry, { current, pick, onDelete, onRename, longPressMs }) {

    const item = document.createElement("div");
    item.className = "chat-sheet-item";
    if (entry.id !== undefined) item.dataset.id = String(entry.id ?? "");

    const row = listRow({
        title: entry.title,
        subtitle: entry.subtitle,
        trailing: entry.trailing,
        onClick: () => pick(entry)
    });

    if (entry.className) row.classList.add(...String(entry.className).split(/\s+/).filter(Boolean));

    if (entry.glyph) {
        const leading = document.createElement("span");
        leading.className = "s-row-leading";
        leading.append(icon(entry.glyph));
        row.prepend(leading);
    }

    if (entry.id === current) {
        row.setAttribute("aria-current", "true");
        const trailing = row.querySelector(".s-row-trailing");
        const mark = document.createElement("span");
        mark.className = "s-row-current";
        mark.append(icon("check"));
        (trailing || row).append(mark);
    }

    if (onDelete) {
        const behind = document.createElement("span");
        behind.className = "chat-sheet-swipe";
        behind.setAttribute("aria-hidden", "true");
        behind.append(icon("trash"));
        item.append(behind);
    }

    item.append(row);

    if (onDelete || onRename) wireGestures(item, row, { entry, onDelete, onRename, longPressMs });

    return item;
}


function buildList(options) {

    const { rows, groups, emptyText } = options;
    const list = document.createElement("div");
    list.className = "chat-sheet-list";
    const visible = rows.filter(entry => !pendingDeletes.has(entry.id));
    const names = groups && groups.length ? groups : [null];
    let count = 0;

    for (const name of names) {

        const members = visible.filter(entry => name === null || entry.group === name);

        if (members.length === 0) continue;

        if (name !== null) {
            const heading = document.createElement("h3");
            heading.className = "chat-sheet-group";
            heading.textContent = name;
            list.append(heading);
        }

        for (const entry of members) {
            list.append(rowFor(entry, options));
            count++;
        }
    }

    if (count === 0) {
        const empty = document.createElement("p");
        empty.className = "home-muted chat-sheet-empty";
        empty.textContent = emptyText || "Nothing here yet.";
        list.append(empty);
    }

    return list;
}


/* a heading stays only while a row under it is showing */
function refreshHeadings(list) {

    for (const heading of list.querySelectorAll(".chat-sheet-group")) {
        let shown = false;
        for (let node = heading.nextElementSibling; node && !node.classList.contains("chat-sheet-group"); node = node.nextElementSibling) {
            if (!node.hidden) shown = true;
        }
        heading.hidden = !shown;
    }
}


function wireSearch(input, list) {

    input.addEventListener("input", () => {

        const query = input.value.trim().toLowerCase();

        for (const item of list.querySelectorAll(".chat-sheet-item")) {
            if (item.classList.contains("is-deleted")) continue;
            item.hidden = Boolean(query) && !item.textContent.toLowerCase().includes(query);
        }

        refreshHeadings(list);
    });
}


/*
| openConversationList({
|     title, label, rows: [{ id, title, subtitle, trailing, glyph, group, className }],
|     groups, current, onPick(entry), onNew, newLabel, searchLabel, emptyText,
|     onDelete(entry, { restore }), onRename(entry, title), trigger, className
| })
*/
export function openConversationList(options) {

    const { title, label, onPick, onNew, newLabel = "New chat", searchLabel = "Search chats", trigger, className } = options;
    let acted = false;
    let sheet = null;

    const act = async run => {
        if (acted) return;
        acted = true;
        await sheet.close();
        run();
    };

    const body = document.createElement("div");
    body.className = "chat-sheet";

    const head = document.createElement("div");
    head.className = "chat-sheet-head";

    const search = document.createElement("input");
    search.type = "search";
    search.className = "home-search chat-sheet-search";
    search.placeholder = searchLabel;
    search.setAttribute("aria-label", searchLabel);
    head.append(search);

    if (onNew) {
        const newButton = document.createElement("button");
        newButton.type = "button";
        newButton.className = "chat-sheet-new";
        newButton.setAttribute("aria-label", newLabel);
        newButton.title = newLabel;
        newButton.append(icon("edit"));
        newButton.addEventListener("click", () => act(onNew));
        head.append(newButton);
    }

    body.append(head);

    const list = buildList({
        ...options,
        longPressMs: options.longPressMs ?? 500,
        pick: entry => act(() => onPick(entry)),
        onDelete: options.onDelete
            ? (entry, { restore }) => {
                refreshHeadings(list);
                options.onDelete(entry, { restore: () => { restore(); refreshHeadings(list); } });
            }
            : null
    });

    body.append(list);
    wireSearch(search, list);

    sheet = createSheet({ title, content: body, trigger, label: label || title, className });
    sheet.open();

    return sheet;
}
