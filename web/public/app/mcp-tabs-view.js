import { html } from "./dom.js";


/* B8 / UI-4.1: the tab strip plus its overflow menu. Tabs scroll sideways
   and picking one keeps it in view; the menu lists every tab so a tab
   scrolled out of sight stays one tap away. */

const TABS = [
    ["servers", "Servers"],
    ["catalog", "Catalogue"],
    ["registry", "Registry"],
    ["import", "Import"],
    ["secrets", "Secrets"],
    ["json", "Raw JSON"],
    ["connect", "Connect"]
];


function pickTab(actions, id, node) {

    actions.tab(id);

    const target = node && node.closest
        ? node.closest(".mcp-workspace").querySelector(`.mcp-tab[data-tab="${id}"]`)
        : null;

    if (target && typeof target.scrollIntoView === "function") {
        target.scrollIntoView({ inline: "center", block: "nearest" });
    }
}


export function McpTabs({ mcp, actions }) {

    const tab = (id, label) => html`<button
        type="button"
        data-tab=${id}
        class=${`mcp-tab${mcp.tab === id ? " active" : ""}`}
        onClick=${event => pickTab(actions, id, event.currentTarget)}
    >${label}</button>`;

    return html`<div class="mcp-tabs-row">
        <div class="mcp-tabs">
            ${TABS.map(([id, label]) => tab(id, label))}
        </div>
        <details class="mcp-tab-menu">
            <summary class="ghost mcp-tab-menu-button" title="All tabs" aria-label="All tabs">⋯</summary>
            <div class="mcp-tab-menu-list" role="menu" aria-label="All tabs">
                ${TABS.map(([id, label]) => html`<button
                    type="button"
                    role="menuitemradio"
                    aria-checked=${mcp.tab === id}
                    class=${`mcp-tab-menu-item${mcp.tab === id ? " active" : ""}`}
                    onClick=${event => {
                        pickTab(actions, id, event.currentTarget);
                        const menu = event.currentTarget.closest("details");
                        if (menu) menu.open = false;
                    }}
                >${label}</button>`)}
            </div>
        </details>
    </div>`;
}
