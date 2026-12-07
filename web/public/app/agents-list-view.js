/*
| The Agents panel's list: three tabs — Internal, Project, Discussion —
| each showing its own group with its count, so the panel reads as three
| lists instead of one long scroll. The controller owns every form and
| the detail view; this module only draws the list and the rows, through
| the helpers and state the controller hands it.
*/

const TABS = Object.freeze([
    ["internal", "Internal"],
    ["project", "Project"],
    ["personas", "Discussion"]
]);


const GROUP_TITLES = Object.freeze({
    internal: "Internal agents",
    project: "Project agents",
    personas: "Discussion personas"
});


function rowFor(group, entry, { ui, paint, node, chip }) {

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
    /* a stale model ref (an unknown provider prefix) is flagged on the row */
    if (entry.model_error) {
        const warning = chip("⚠ model", "agent-model-error");
        warning.title = entry.model_error;
        row.append(warning);
    }
    return row;
}


export function renderAgentsList(body, deps) {

    const { ui, paint, node, chip, action, messageNode, sayInto, request } = deps;
    const data = ui.data || {};
    const message = messageNode();
    const wrap = node("div", "agents-list-view");

    const tabs = node("div", "segmented agents-tabs");
    tabs.setAttribute("role", "tablist");
    for (const [group, label] of TABS) {
        const entries = data[group] || [];
        const tab = action(`${label} · ${entries.length}`, "segment", () => {
            if (ui.tab !== group) {
                ui.tab = group;
                paint();
            }
        });
        tab.setAttribute("role", "tab");
        tab.setAttribute("aria-checked", ui.tab === group ? "true" : "false");
        tabs.append(tab);
    }
    wrap.append(tabs);

    const group = TABS.some(([id]) => id === ui.tab) ? ui.tab : "internal";
    const entries = data[group] || [];

    const section = node("section", "agents-group");
    const head = node("div", "agents-group-head");
    head.append(node("h3", "agents-group-title", `${GROUP_TITLES[group]} · ${entries.length}`));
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
    for (const entry of entries) list.append(rowFor(group, entry, { ui, paint, node, chip }));
    section.append(list);
    wrap.append(section);

    body.replaceChildren(message, wrap);
}
