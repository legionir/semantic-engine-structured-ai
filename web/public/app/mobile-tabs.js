/*
|--------------------------------------------------------------------------
| Phone tab bar
|--------------------------------------------------------------------------
|
| Under 640px (styles/mobile-tabs.css) the page keeps one bar at the
| bottom: Terminal · Files · Chat · Projects · More, Chat in the middle.
|
|   Chat       back to the conversation: closes the pages, the dialogs
|              that can be dismissed, the More sheet and the dashboard
|   Terminal,  pages: the same views as their header buttons, but drawn in
|   Files,     the page between the header and the bar instead of as a
|   Projects   dialog over it. However one is opened (tab, menu, command
|              palette), its dialog is marked `as-page`; the CSS makes it a
|              page on phones only, so from 640px up it is a dialog again.
|              A dialog opened from a page (an editor, a confirmation)
|              still floats over it.
|   More       the header menu, in the shared bottom sheet above the bar
|              (more-sheet.js, loaded on the first tap), with a search
|              field and the project bar's controls (it is hidden on
|              phones) on top; History lives there
|
| More carries a badge: the number of approvals waiting, or a dot when the
| log has new errors. On a desktop the header's More button carries the
| dot, and the waiting approvals get their own button in the header row.
*/

import { el } from "./console-core.js";
import { lazy } from "./lazy.js";
import { closeDialogSheets, isPhoneLayout } from "./dialog.js";


const openMoreSheet = lazy(() => import("./more-sheet.js"), "openMoreSheet");
const closeMoreSheet = lazy(() => import("./more-sheet.js"), "closeMoreSheet");

/* the sheet module is only asked to close once it has opened a sheet */
let moreSheetUsed = false;


const TAB_TARGETS = { terminal: "terminalButton", files: "filesButton", projects: "projectsButton" };

/* the dialog class that makes each view a page */
const PAGE_DIALOGS = { terminal: "terminal-modal", files: "files-modal", projects: "projects-modal" };


function header() {

    return el("consoleHeader");
}


function backdrops() {

    return [...document.body.children].filter(node => node.classList?.contains("modal-backdrop"));
}


function pageOf(backdrop) {

    const dialog = backdrop.firstElementChild;
    if (!dialog) return null;

    return Object.keys(PAGE_DIALOGS).find(tab => dialog.classList.contains(PAGE_DIALOGS[tab])) || null;
}


/* the page being shown: the last one opened that is still open */
export function activePage() {

    const pages = backdrops().filter(backdrop => backdrop.classList.contains("as-page"));

    return pages.length ? pages[pages.length - 1].dataset.page : null;
}


function markPages() {

    for (const backdrop of backdrops()) {
        if (backdrop.classList.contains("as-page")) continue;
        const tab = pageOf(backdrop);
        if (!tab) continue;
        backdrop.classList.add("as-page");
        backdrop.dataset.page = tab;
    }

    /* one page shows at a time: the newest; an older one waits under it */
    const pages = backdrops().filter(backdrop => backdrop.classList.contains("as-page"));
    pages.forEach((backdrop, index) => backdrop.classList.toggle("page-behind", index < pages.length - 1));

    document.body.classList.toggle("page-open", pages.length > 0);
    syncTabs();
}


export function isMoreOpen() {

    return Boolean(header()?.classList.contains("menu-open"));
}


export function setMoreOpen(open) {

    const bar = header();
    if (!bar) return;

    bar.classList.toggle("menu-open", open);
    el("mobileMenuToggle")?.setAttribute("aria-expanded", String(open));
    syncMoreSheet();
    syncTabs();
}


/* phones: the open menu is the More sheet; however the menu closes (a
   choice, a tab, the click-outside handler), the sheet follows */
function syncMoreSheet() {

    if (isMoreOpen() && isPhoneLayout()) {
        moreSheetUsed = true;
        void openMoreSheet({ wanted: isMoreOpen, onClosed: () => { if (isMoreOpen()) setMoreOpen(false); } });
        return;
    }

    if (!isMoreOpen() && moreSheetUsed) void closeMoreSheet();
}


/* the project the sheet names: the project bar's label and path */
function fillSheetProject() {

    const name = el("mobileSheetProjectName");
    const path = el("mobileSheetWorkspace");

    if (name) name.textContent = el("activeProjectName")?.textContent?.trim() || "";
    if (path) { path.textContent = el("workspace")?.textContent?.trim() || ""; const t = el("workspace")?.getAttribute("title"); if (t) path.setAttribute("title", t); else path.removeAttribute("title"); }
}


/* which tab is the current one: More while its sheet is open, else the page, else Chat */
function currentTab() {

    if (isMoreOpen()) return "more";

    const page = activePage();
    if (page) return page;

    const dashboard = el("projectDashboard");
    if (dashboard && !dashboard.hidden) return "projects";

    return "chat";
}


export function syncTabs() {

    const more = isMoreOpen();
    const current = currentTab();

    if (more) fillSheetProject();

    el("tabMore")?.setAttribute("aria-expanded", String(more));

    for (const tab of el("mobileTabs")?.querySelectorAll("[data-tab]") || []) {
        if (tab.dataset.tab === "more") continue;
        if (tab.dataset.tab === current) tab.setAttribute("aria-current", "page");
        else tab.removeAttribute("aria-current");
    }
}


/* approvals waiting (a number) beat new log errors (a dot) */
export function syncMoreBadge() {

    const badge = el("tabMoreBadge");
    if (!badge) return;

    const approvals = el("approvalsButton");
    const count = approvals && !approvals.hidden ? Number(el("approvalsCount")?.textContent || 0) : 0;
    const logs = el("logsBadge");
    const logErrors = Boolean(logs && !logs.hidden);

    badge.classList.toggle("dot", count === 0 && logErrors);
    badge.textContent = count > 0 ? String(count) : "";
    badge.hidden = count === 0 && !logErrors;

    el("tabMore")?.setAttribute("aria-label", count > 0 ? `More, ${count} approval${count === 1 ? "" : "s"} waiting` : logErrors ? "More, new log errors" : "More");

    /* the desktop header: approvals beside the main views, the dot on More */
    const headerApprovals = el("headerApprovals");
    if (headerApprovals) {
        headerApprovals.hidden = count === 0;
        const label = el("headerApprovalsCount");
        if (label) label.textContent = String(count);
    }

    const moreBadge = el("moreBadge");
    if (moreBadge) moreBadge.hidden = !logErrors;
    el("mobileMenuToggle")?.setAttribute("aria-label", logErrors ? "More, new log errors" : "More");
}


/* plan S7: a pending approval is never closed by switching tabs */
const isApproval = backdrop => Boolean(backdrop.querySelector?.(".approval-modal"));


/* closes dialogs from the top while `keep` says no; an approval stops it */
function closeDialogs(keep = () => false) {

    /* modal.js is a classic script: `const Modal` is a global binding, not a
       property of globalThis, so it is named directly like everywhere else */
    const modal = typeof Modal === "undefined" ? null : Modal;

    for (let guard = 0; modal && modal.openCount > 0 && guard < 20; guard++) {
        const top = backdrops().pop();
        if (top && (isApproval(top) || keep(top))) break;
        if (!modal.closeTop("tab")) break;
    }

    /* the dialogs a phone draws as sheets (dialog.js) */
    closeDialogSheets("tab");
}


export function showChat() {

    setMoreOpen(false);
    closeDialogs();

    const dashboard = el("projectDashboard");
    if (dashboard && !dashboard.hidden) el("dashboardBack")?.click();

    const chat = el("chat");
    if (chat) chat.scrollTop = chat.scrollHeight;
}


function showPage(tab) {

    setMoreOpen(false);

    /* already there: only what was opened over it goes */
    if (activePage() === tab) {
        closeDialogs(top => top.dataset.page === tab);
        return;
    }

    closeDialogs();
    el(TAB_TARGETS[tab])?.click();
}


function selectTab(tab) {

    if (tab === "chat") {
        showChat();
        return;
    }

    if (tab === "more") {
        setMoreOpen(!isMoreOpen());
        return;
    }

    showPage(tab);
}


export function initMobileTabs() {

    const bar = el("mobileTabs");
    if (!bar) return;

    bar.addEventListener("click", event => {
        const tab = event.target.closest("[data-tab]");
        if (tab) selectTab(tab.dataset.tab);
    });

    el("sheetNewConversation")?.addEventListener("click", () => el("clearButton")?.click());
    el("sheetNewProject")?.addEventListener("click", () => el("newProjectButton")?.click());

    /* the header menu closes itself (a choice, Escape, a click outside), dialogs
       come and go on <body>, the dashboard shows and hides: the tabs follow all
       three, and the badge follows its counters */
    if (typeof MutationObserver === "function") {
        const menu = header();
        if (menu) new MutationObserver(() => { syncMoreSheet(); syncTabs(); }).observe(menu, { attributes: true, attributeFilter: ["class"] });

        new MutationObserver(markPages).observe(document.body, { childList: true });

        const dashboard = el("projectDashboard");
        if (dashboard) new MutationObserver(syncTabs).observe(dashboard, { attributes: true, attributeFilter: ["hidden"] });

        const watched = [el("approvalsButton"), el("approvalsCount"), el("logsBadge")].filter(Boolean);
        const observer = new MutationObserver(syncMoreBadge);
        for (const node of watched) observer.observe(node, { attributes: true, childList: true, characterData: true, subtree: true });
    }

    markPages();
    syncMoreBadge();
}


export const mobileTabsActions = { selectTab, fillSheetProject, activePage };
