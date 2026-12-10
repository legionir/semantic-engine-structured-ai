/*
|--------------------------------------------------------------------------
| The phones' More sheet (UI-2.1, S2-3)
|--------------------------------------------------------------------------
|
| Under 640px the More tab shows the header menu (#consoleMenu) in the
| shared bottom sheet (ui/sheet.js): focus is trapped in it, Escape, Back,
| the backdrop or a swipe down close it, and focus goes back to the tab.
| The menu node itself moves into the sheet and back to the header when the
| sheet closes, so every button keeps its listeners and its state.
|
| A search field on top filters the entries as the operator types (their
| label, title and accessible name); Enter opens the first match. The
| headings of groups with no match hide, and "No matches" says so.
|
| mobile-tabs.js opens it lazily, so neither this module nor the sheet is
| on the console's first paint.
|--------------------------------------------------------------------------
*/

import { createSheet, whenSheetsSettled } from "../ui/sheet.js";
import { el } from "./console-core.js";


let sheet = null;
let home = null;
let parts = null;
let opening = null;


function entries(menu) {

    return [...menu.querySelectorAll(".bar-nav > button, #approvalsButton")];
}


/* shown by the page's own rules (not hidden, not display:none on phones) */
function shownByPage(item) {

    if (item.hidden) return false;
    if (typeof getComputedStyle !== "function") return true;

    return getComputedStyle(item).display !== "none";
}


function filterMenu(menu, query) {

    const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    let shown = 0;
    let first = null;

    for (const item of entries(menu)) {
        item.classList.remove("more-filtered");
        const text = [item.textContent, item.getAttribute("aria-label"), item.getAttribute("title")]
            .filter(Boolean).join(" ").toLowerCase();
        const match = words.every(word => text.includes(word));
        item.classList.toggle("more-filtered", !match);
        if (match && shownByPage(item)) {
            shown += 1;
            first = first || item;
        }
    }

    /* a group's heading goes when none of its entries is left */
    for (const separator of menu.querySelectorAll(".bar-nav-sep")) {
        let next = separator.nextElementSibling;
        let any = false;
        while (next && !next.classList.contains("bar-nav-sep")) {
            if (!next.classList.contains("more-filtered") && shownByPage(next)) any = true;
            next = next.nextElementSibling;
        }
        separator.classList.toggle("more-filtered", words.length > 0 && !any);
    }

    menu.querySelector(".mobile-sheet-project")?.classList.toggle("more-filtered", words.length > 0);

    return { shown, first, searching: words.length > 0 };
}


function clearFilter(menu) {

    for (const node of menu.querySelectorAll(".more-filtered")) node.classList.remove("more-filtered");
}


function buildSearch(menu) {

    const field = document.createElement("input");
    field.type = "search";
    field.className = "more-sheet-search";
    field.placeholder = "Search";
    field.autocomplete = "off";
    field.setAttribute("aria-label", "Search More");
    field.setAttribute("aria-controls", "consoleMenu");

    const empty = document.createElement("p");
    empty.className = "more-sheet-empty";
    empty.setAttribute("role", "status");
    empty.textContent = "No matches";
    empty.hidden = true;

    let first = null;

    field.addEventListener("input", () => {
        const result = filterMenu(menu, field.value);
        first = result.first;
        empty.hidden = !result.searching || result.shown > 0;
    });

    field.addEventListener("keydown", event => {
        if (event.key !== "Enter") return;
        event.preventDefault();
        if (field.value.trim() && first) first.click();
    });

    return { field, empty };
}


function restore(menu, onClosed) {

    clearFilter(menu);
    if (home?.parent) home.parent.insertBefore(menu, home.next && home.next.parentNode === home.parent ? home.next : null);
    home = null;
    parts = null;
    sheet = null;
    if (typeof onClosed === "function") onClosed();
}


/* wanted() is asked again once earlier sheets have left history: a tap
   that closed the menu meanwhile leaves it closed */
export function openMoreSheet({ onClosed, wanted = () => true } = {}) {

    if (sheet?.isOpen) return Promise.resolve(sheet);

    opening = opening || whenSheetsSettled().then(() => {
        opening = null;
        return wanted() ? mountSheet(onClosed) : null;
    });

    return opening;
}


function mountSheet(onClosed) {

    if (sheet?.isOpen) return sheet;

    const menu = el("consoleMenu");
    if (!menu) return null;

    home = { parent: menu.parentNode, next: menu.nextSibling };
    parts = buildSearch(menu);

    const content = document.createElement("div");
    content.className = "more-sheet-content";
    content.append(parts.field, parts.empty, menu);

    sheet = createSheet({
        title: "More",
        content,
        trigger: el("tabMore"),
        label: "More",
        className: "more-sheet",
        onClose: () => restore(menu, onClosed)
    });
    sheet.open();

    /* the sheet starts on itself, not in the field: a phone would raise its
       keyboard over the menu before the operator asked to search */
    content.closest(".s-sheet")?.focus();

    return sheet;
}


export function closeMoreSheet() {

    if (opening) return opening.then(() => closeMoreSheet());

    return sheet ? sheet.close() : Promise.resolve();
}


export function isMoreSheetOpen() {

    return Boolean(sheet?.isOpen);
}
