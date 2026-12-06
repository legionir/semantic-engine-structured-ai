"use strict";

/*
| ui.test.js: the Agents panel (plan phase 4, items 35-41)
|
| The header menu's Agents button opens every agent (GET /api/agents) in
| three groups: the internal agents with their full profile and the live
| model each one executes on (items 35/36/37), an AGENT_OVERRIDES-only
| edit/reset flow for them (items 38/39 — agents.json untouched), project
| agents created, edited and deleted through /api/projects/:id/agents
| where every field validates before a request leaves and a 400's errors
| land next to their field (items 40/41), and the discussion personas,
| read-only at their model_role layer.
*/

const assert = require("assert");
const path = require("path");
const { pathToFileURL } = require("url");
const harness = require("../harness");
const { waitFor } = require("../../helpers/wait-for");

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));


function listing() {
    return {
        internal: [
            {
                name: "main_agent", kind: "internal", layer: "MAIN",
                description: "Root orchestrator.",
                persona: "orchestrator",
                delegation: { enabled: true, max_depth: 3, max_children: 4 },
                tools: "*", forbidden_tools: [], skills: ["git"],
                maxTurns: null, temperature: 0.2, model: null,
                effective_model: "test-model", model_source: "default",
                override: null,
                instructions: "# Orchestrator\n\nDelegates with **care**."
            },
            {
                name: "code_analysis", kind: "internal", layer: "L1",
                description: "Static analysis.",
                persona: null, delegation: null,
                tools: ["fs_read"], forbidden_tools: [], skills: [],
                maxTurns: null, temperature: null, model: "auto-switch",
                effective_model: "p2/m5", model_source: "agent",
                override: { model: "p2/m5", temperature: 0.7 },
                instructions: "Review **carefully**."
            }
        ],
        project: [
            {
                name: "reviewer", kind: "project", layer: "L1",
                description: "Reviews diffs.",
                persona: "project:reviewer",
                delegation: { enabled: false, max_depth: 0, max_children: 0 },
                tools: ["fs_read"], forbidden_tools: ["fs_write"], skills: [],
                maxTurns: 12, temperature: null, model: "auto-switch",
                effective_model: "test-model", model_source: "default",
                override: null,
                project_id: "prj-a", project_name: "Alpha",
                instructions: "Say **no** to bugs.",
                source: ".agent/agents/reviewer.md"
            }
        ],
        personas: [
            {
                id: "security", name: "Security Agent",
                description: "Attack surface lens.",
                model_role: "L1", layer: "L1",
                effective_model: "test-model", model_source: "default"
            }
        ],
        known: { tools: ["fs_read", "fs_write", "fs_list", "git_status"], skills: ["git"] }
    };
}


function builder() {
    return {
        name: "builder", kind: "project", layer: "L1",
        description: "", persona: "project:builder",
        delegation: { enabled: false, max_depth: 0, max_children: 0 },
        tools: ["fs_read"], forbidden_tools: [], skills: [],
        maxTurns: null, temperature: null, model: "",
        effective_model: "test-model", model_source: "default",
        override: null,
        project_id: "prj-a", project_name: "Alpha",
        instructions: "Build things.",
        source: ".agent/agents/builder.md"
    };
}


/* code_analysis without its override: the detail a reset lands on */
function withoutOverride(data) {
    const entry = data.internal.find(agent => agent.name === "code_analysis");
    entry.override = null;
    entry.effective_model = "test-model";
    entry.model_source = "default";
    return data;
}


module.exports = async function agentsPageCases({ test, backdrops, console_ }) {

    const agents = await import(pathToFileURL(path.join(harness.PUBLIC_DIR, "app", "agents-controller.js")).href);

    await test("the project form mirrors the server's field checks (item 41)", async () => {

        const { validateProject } = agents;
        const knownTools = ["fs_read", "fs_write"];

        assert.deepEqual(validateProject(
            { name: "builder", instructions: "Build things.", tools: "fs_read", temperature: "", maxTurns: "" },
            { creating: true, knownTools }
        ), {});
        assert.match(validateProject({ name: "Bad Name!", instructions: "x" }, { creating: true }).name, /a-z/);
        assert.match(validateProject({ name: "main_agent", instructions: "x" }, { creating: true }).name, /main_agent/);
        assert.match(validateProject({ name: "builder", instructions: "  " }, { creating: true }).instructions, /required/);
        assert.match(validateProject(
            { name: "builder", instructions: "x", tools: "fs_read, ghost" },
            { creating: true, knownTools }
        ).tools, /Unknown tool: ghost/);
        assert.match(validateProject({ name: "builder", instructions: "x", temperature: "9" }, { creating: true }).temperature, /between 0 and 2/);
        assert.match(validateProject({ name: "builder", instructions: "x", maxTurns: "0" }, { creating: true }).maxTurns, /whole number/);
        assert.match(validateProject(
            { name: "reviewer", instructions: "x", project: "prj-a" },
            { creating: true, taken: name => name === "reviewer" ? "A project agent with this name already exists." : null }
        ).name, /already exists/);
    });

    await test("the Agents panel lists every agent in three groups with its live model (items 35/36)", async () => {

        console_.reply("/api/agents", listing());

        const button = document.getElementById("agentsButton");
        assert.ok(button.closest("#consoleMenu .bar-nav"), "Agents lives in the header menu");

        button.dispatch("click");
        await sleep(20);

        const dialog = () => document.querySelector(".s-sheet.agents-modal");
        assert.ok(dialog(), "the Agents panel opened");
        assert.equal(document.querySelectorAll(".s-sheet-backdrop").length, 1, "one sheet backdrop, no modal page");
        assert.equal(backdrops().length, 0, "Agents is no longer a modal page on phones");

        const subtitle = dialog().querySelector(".agents-sheet-subtitle").textContent.split("·").map(item => item.trim());
        assert.deepEqual(subtitle, ["2 internal", "1 project", "1 personas"]);

        /* three tabs carry their counts; only the chosen tab's list is drawn */
        const tabs = () => [...dialog().querySelectorAll(".agents-tabs .segment")];
        assert.deepEqual(tabs().map(tab => tab.textContent),
            ["Internal · 2", "Project · 1", "Discussion · 1"]);
        assert.equal(tabs()[0].getAttribute("aria-checked"), "true", "Internal opens first");

        const groupTitle = () => dialog().querySelector(".agents-group-title").textContent
            .split("·").map(item => item.trim());
        const row = name => dialog().querySelector(`.agent-row[data-agent="${name}"]`);

        assert.deepEqual(groupTitle(), ["Internal agents", "2"]);
        assert.equal(dialog().querySelectorAll(".agent-row").length, 2, "one list per tab");
        assert.equal(dialog().querySelector(".agents-new"), null, "New project agent lives on its own tab");

        const analysis = row("code_analysis");
        assert.ok(analysis, "the internal row is keyed by name");
        assert.match(analysis.querySelector(".agent-model").textContent, /p2\/m5/);
        assert.match(analysis.querySelector(".agent-source").textContent, /agent/);
        assert.ok(analysis.querySelector(".agent-override"), "an overridden agent carries the override chip");

        const main = row("main_agent");
        assert.match(main.querySelector(".agent-model").textContent, /test-model/);
        assert.match(main.querySelector(".agent-source").textContent, /default/);
        assert.equal(main.querySelector(".agent-override"), null);

        tabs()[1].dispatch("click");
        await sleep(5);
        assert.deepEqual(groupTitle(), ["Project agents", "1"]);
        assert.ok(dialog().querySelector(".agents-new"), "the Project tab offers a New project agent button");
        const reviewer = row("reviewer");
        assert.match(reviewer.querySelector(".agent-kind").textContent, /project/);
        assert.match(reviewer.querySelector(".agent-layer").textContent, /L1/);

        tabs()[2].dispatch("click");
        await sleep(5);
        assert.deepEqual(groupTitle(), ["Discussion personas", "1"]);
        const persona = row("Security Agent");
        assert.match(persona.querySelector(".agent-kind").textContent, /persona/);
        assert.match(persona.querySelector(".agent-model").textContent, /test-model/);

        tabs()[0].dispatch("click");
        await sleep(5);
        assert.ok(row("code_analysis"), "back on Internal for the detail tests");
    });

    await test("an agent's detail shows every field and renders its instructions as markdown (item 37)", async () => {

        const dialog = () => document.querySelector(".s-sheet.agents-modal");
        const row = name => dialog().querySelector(`.agent-row[data-agent="${name}"]`);

        row("code_analysis").dispatch("click");
        await sleep(5);

        assert.equal(dialog().querySelector(".agents-detail-title").textContent, "code_analysis");
        const labels = [...dialog().querySelectorAll("dl.agents-fields dt")].map(item => item.textContent);
        assert.deepEqual(labels, [
            "Name", "Kind", "Layer", "Description", "Persona", "Delegation",
            "Tools", "Forbidden tools", "Skills", "maxTurns", "Temperature",
            "Model", "Override", "Effective model", "Model source"
        ]);

        const field = key => dialog().querySelector(`dd[data-field="${key}"]`).textContent;
        assert.equal(field("name"), "code_analysis");
        assert.equal(field("tools"), "fs_read");
        assert.equal(field("temperature"), "\u2014");
        assert.equal(field("effective_model"), "p2/m5");
        assert.equal(field("model_source"), "agent");
        assert.match(field("override"), /p2\/m5/);

        assert.equal(dialog().querySelector(".agents-md-title").textContent, "Instructions");
        assert.equal(dialog().querySelector(".agents-md strong").textContent, "carefully");
        assert.ok(dialog().querySelector(".agents-md p.md-paragraph"), "the instructions are rendered markdown");

        dialog().querySelector(".agents-back").dispatch("click");
        await sleep(5);
        assert.ok(dialog().querySelector(".agents-group-title"), "Back returns to the list");

        /* main_agent: delegation spelled out, the heading rendered too; its
           registry tools are the "*" string, not an array (real agents.json) */
        row("main_agent").dispatch("click");
        await sleep(5);
        assert.equal(field("tools"), "*", "a string tools value renders without crashing");
        const delegation = field("delegation").split("·").map(item => item.trim());
        assert.deepEqual(delegation, ["enabled", "depth 3", "children 4"]);
        assert.match(dialog().querySelector(".agents-md").textContent, /Orchestrator/);
        assert.ok(dialog().querySelector(".agents-md h1.md-heading"));

        dialog().querySelector(".agents-back").dispatch("click");
        await sleep(5);
        assert.ok(dialog().querySelector(".agents-group-title"));
    });

    await test("an internal override is edited through AGENT_OVERRIDES only (item 38)", async () => {

        const dialog = () => document.querySelector(".s-sheet.agents-modal");
        dialog().querySelector('.agent-row[data-agent="code_analysis"]').dispatch("click");
        await sleep(5);

        dialog().querySelector(".agents-edit").dispatch("click");
        await sleep(5);

        const form = dialog().querySelector("form.agents-form");
        assert.ok(form, "the override form opened");
        assert.equal(dialog().querySelector(".agents-form-title").textContent, "Override code_analysis");
        assert.match(dialog().querySelector(".agents-hint").textContent, /AGENT_OVERRIDES/);
        assert.match(dialog().querySelector(".agents-hint").textContent, /agents\.json is never touched/);
        assert.equal(form.querySelector('[data-field="model"]').value, "p2/m5");
        assert.equal(form.querySelector('[data-field="temperature"]').value, "0.7");

        /* a temperature out of range stops the request in the browser */
        form.querySelector('[data-field="temperature"]').value = "9";
        dialog().querySelector(".agents-save").dispatch("click");
        await sleep(10);
        const wrap = form.querySelector('[data-field="temperature"]').closest(".agents-field");
        assert.ok(wrap.classList.contains("has-error"));
        assert.match(wrap.querySelector(".agents-field-error").textContent, /between 0 and 2/);
        assert.ok(!console_.posted.some(item => item.method === "PUT" && item.url === "/api/agents/code_analysis"),
            "nothing is sent with an invalid field");

        /* a valid override saves, reloads and shows the new live model */
        const saved = listing();
        const target = saved.internal.find(agent => agent.name === "code_analysis");
        target.override = { model: "p3/m6", temperature: 0.5 };
        target.effective_model = "p3/m6";
        console_.reply("PUT /api/agents/code_analysis", { agent: target });
        console_.reply("/api/agents", saved);

        form.querySelector('[data-field="temperature"]').value = "0.5";
        form.querySelector('[data-field="model"]').value = "p3/m6";
        dialog().querySelector(".agents-save").dispatch("click");
        await sleep(20);

        const put = console_.posted.filter(item => item.method === "PUT" && item.url === "/api/agents/code_analysis").pop();
        assert.deepEqual(put.body, { model: "p3/m6", temperature: "0.5" }, "temperature travels as the raw string");
        assert.match(dialog().querySelector(".agents-msg").textContent, /Override saved for code_analysis/);
        assert.equal(dialog().querySelector('dd[data-field="effective_model"]').textContent, "p3/m6");
        assert.match(dialog().querySelector('dd[data-field="override"]').textContent, /p3\/m6/);
    });

    await test("resetting an override asks first, then DELETEs it (item 39)", async () => {

        const dialog = () => document.querySelector(".s-sheet.agents-modal");
        console_.reply("DELETE /api/agents/code_analysis", { agent: {} });
        console_.reply("/api/agents", withoutOverride(listing()));

        dialog().querySelector(".agents-reset").dispatch("click");
        await sleep(10);

        let confirm = document.querySelector(".modal.confirm-modal");
        assert.ok(confirm, "reset asks first");
        assert.match(confirm.textContent, /Reset override/);
        assert.match(confirm.textContent, /code_analysis/);
        assert.equal(backdrops().length, 1, "the confirm dialog stacks over the sheet");
        assert.equal(document.querySelectorAll(".s-sheet-backdrop").length, 1, "the sheet stays open under it");

        [...confirm.querySelectorAll(".modal-foot button")].find(button => button.textContent === "Cancel").dispatch("click");
        await sleep(10);
        assert.equal(document.querySelector(".modal.confirm-modal"), null);
        assert.ok(!console_.posted.some(item => item.method === "DELETE" && item.url === "/api/agents/code_analysis"),
            "cancel sends nothing");
        assert.ok(dialog().querySelector(".agents-edit"), "still on the detail");

        dialog().querySelector(".agents-reset").dispatch("click");
        await sleep(10);
        confirm = document.querySelector(".modal.confirm-modal");
        [...confirm.querySelectorAll(".modal-foot button")].find(button => button.textContent === "Reset").dispatch("click");
        await sleep(20);

        assert.ok(console_.posted.some(item => item.method === "DELETE" && item.url === "/api/agents/code_analysis"));
        assert.match(dialog().querySelector(".agents-msg").textContent, /runs on its default again/);
        assert.equal(dialog().querySelector('dd[data-field="override"]').textContent, "\u2014");
        assert.equal(dialog().querySelector('dd[data-field="effective_model"]').textContent, "test-model");
    });

    await test("a project agent's bad fields never leave the browser; a 400 lands next to its field (item 41)", async () => {

        const dialog = () => document.querySelector(".s-sheet.agents-modal");
        dialog().querySelector(".agents-back").dispatch("click");
        await sleep(5);

        console_.reply("/api/projects", { projects: [{ id: "prj-a", name: "Alpha", rootPath: "/tmp/a" }] });
        [...dialog().querySelectorAll(".agents-tabs .segment")][1].dispatch("click");
        await sleep(5);
        dialog().querySelector(".agents-new").dispatch("click");
        await sleep(20);

        const form = dialog().querySelector("form.agents-form");
        assert.ok(form, "the create form opened");
        assert.equal(dialog().querySelector(".agents-form-title").textContent, "New project agent");
        const projectSelect = form.querySelector('[data-field="project"]');
        assert.equal(projectSelect.options.length, 1);
        assert.equal(projectSelect.options[0].textContent, "Alpha (prj-a)");
        projectSelect.value = "prj-a";

        const errorOf = key => form.querySelector(`[data-field="${key}"]`)
            .closest(".agents-field").querySelector(".agents-field-error").textContent;

        form.querySelector('[data-field="name"]').value = "Bad Name!";
        form.querySelector('[data-field="tools"]').value = "fs_read, ghost_tool";
        form.querySelector('[data-field="temperature"]').value = "9";
        dialog().querySelector(".agents-save").dispatch("click");
        await sleep(10);

        assert.match(errorOf("name"), /a-z/);
        assert.match(errorOf("instructions"), /required/);
        assert.match(errorOf("tools"), /Unknown tool: ghost_tool/);
        assert.match(errorOf("temperature"), /between 0 and 2/);
        assert.ok(!console_.posted.some(item => item.method === "POST" && item.url === "/api/projects/prj-a/agents"),
            "client validation blocked the request");

        /* valid client fields reach the server; its 400 lands on the model */
        form.querySelector('[data-field="name"]').value = "builder";
        form.querySelector('[data-field="instructions"]').value = "Build things.";
        form.querySelector('[data-field="tools"]').value = "fs_read";
        form.querySelector('[data-field="temperature"]').value = "";
        form.querySelector('[data-field="model"]').value = "bogus/model";
        console_.reply("POST /api/projects/prj-a/agents",
            { __status: 400, body: { errors: { model: "Unknown model: bogus/model" } } });

        dialog().querySelector(".agents-save").dispatch("click");
        await sleep(10);

        assert.ok(console_.posted.some(item => item.method === "POST" && item.url === "/api/projects/prj-a/agents"),
            "valid fields reach the server");
        assert.match(errorOf("model"), /Unknown model/);
        assert.ok(form.querySelector('[data-field="model"]').closest(".agents-field").classList.contains("has-error"));
        assert.ok(dialog().querySelector("form.agents-form"), "the form stays open on a 400");
    });

    await test("a valid project agent is created and appears in the list (item 40)", async () => {

        const dialog = () => document.querySelector(".s-sheet.agents-modal");
        const form = dialog().querySelector("form.agents-form");
        assert.ok(form, "the create form is still open from the 400");

        const created = builder();
        const after = listing();
        after.project.push(created);
        console_.reply("POST /api/projects/prj-a/agents", { __status: 201, body: { agent: created } });
        console_.reply("/api/agents", after);

        form.querySelector('[data-field="model"]').value = "";
        dialog().querySelector(".agents-save").dispatch("click");
        await sleep(20);

        const post = console_.posted.filter(item => item.method === "POST" && item.url === "/api/projects/prj-a/agents").pop();
        assert.equal(post.body.name, "builder");
        assert.equal(post.body.instructions, "Build things.");
        assert.equal(post.body.project, undefined, "the project travels in the URL, not the body");

        assert.match(dialog().querySelector(".agents-msg").textContent, /Created builder/);
        assert.ok(dialog().querySelector('.agent-row[data-agent="builder"]'), "the new agent is listed");
        assert.ok(dialog().querySelector('.agent-row[data-agent="reviewer"]'));
        const subtitle = dialog().querySelector(".agents-sheet-subtitle").textContent.split("·").map(item => item.trim());
        assert.deepEqual(subtitle, ["2 internal", "2 project", "1 personas"], "the counts follow the mutation");
    });

    await test("a project agent is edited and deleted through /api/projects/:id/agents (item 40)", async () => {

        const dialog = () => document.querySelector(".s-sheet.agents-modal");
        dialog().querySelector('.agent-row[data-agent="reviewer"]').dispatch("click");
        await sleep(5);
        assert.equal(dialog().querySelector(".agents-detail-title").textContent, "reviewer");

        /* edit: the form carries the file's values, identity stays in the URL */
        dialog().querySelector(".agents-edit").dispatch("click");
        await sleep(5);
        let form = dialog().querySelector("form.agents-form");
        assert.equal(dialog().querySelector(".agents-form-title").textContent, "Edit Alpha / reviewer");
        assert.equal(form.querySelector('[data-field="instructions"]').value, "Say **no** to bugs.");
        assert.equal(form.querySelector('[data-field="name"]'), null, "edit keeps the agent's name out of the form");
        assert.equal(form.querySelector('[data-field="project"]'), null, "edit keeps the agent's project out of the form");

        const edited = listing();
        edited.project.push(builder());
        edited.project.find(agent => agent.name === "reviewer").description = "Reviews diffs carefully.";
        console_.reply("PUT /api/projects/prj-a/agents/reviewer", { agent: edited.project[0] });
        console_.reply("/api/agents", edited);

        form.querySelector('[data-field="description"]').value = "Reviews diffs carefully.";
        dialog().querySelector(".agents-save").dispatch("click");
        await sleep(20);

        const put = console_.posted.filter(item => item.method === "PUT" && item.url === "/api/projects/prj-a/agents/reviewer").pop();
        assert.equal(put.body.description, "Reviews diffs carefully.");
        assert.equal(put.body.name, undefined, "edit never restates the name");
        assert.match(dialog().querySelector(".agents-msg").textContent, /Saved reviewer/);
        assert.equal(dialog().querySelector('dd[data-field="description"]').textContent, "Reviews diffs carefully.");

        /* delete asks first; Cancel sends nothing */
        const gone = listing();
        gone.project = [builder()];
        console_.reply("DELETE /api/projects/prj-a/agents/reviewer", { deleted: "reviewer" });
        console_.reply("/api/agents", gone);

        dialog().querySelector(".agents-delete").dispatch("click");
        await sleep(10);
        let confirm = document.querySelector(".modal.confirm-modal");
        assert.ok(confirm, "delete asks first");
        assert.match(confirm.textContent, /reviewer/);

        [...confirm.querySelectorAll(".modal-foot button")].find(button => button.textContent === "Cancel").dispatch("click");
        await sleep(10);
        assert.equal(document.querySelector(".modal.confirm-modal"), null);
        assert.ok(!console_.posted.some(item => item.method === "DELETE" && item.url === "/api/projects/prj-a/agents/reviewer"),
            "cancel sends nothing");
        assert.ok(dialog().querySelector(".agents-delete"), "still on the detail");

        dialog().querySelector(".agents-delete").dispatch("click");
        await sleep(10);
        confirm = document.querySelector(".modal.confirm-modal");
        [...confirm.querySelectorAll(".modal-foot button")].find(button => button.textContent === "Delete").dispatch("click");
        await sleep(20);

        assert.ok(console_.posted.some(item => item.method === "DELETE" && item.url === "/api/projects/prj-a/agents/reviewer"));
        assert.match(dialog().querySelector(".agents-msg").textContent, /Deleted reviewer/);
        assert.equal(dialog().querySelector('.agent-row[data-agent="reviewer"]'), null, "the row is gone");
        assert.ok(dialog().querySelector('.agent-row[data-agent="builder"]'), "the other project agent stays");
    });

    await test("discussion personas open read-only at their model_role layer", async () => {

        const dialog = () => document.querySelector(".s-sheet.agents-modal");
        [...dialog().querySelectorAll(".agents-tabs .segment")][2].dispatch("click");
        await sleep(5);
        dialog().querySelector('.agent-row[data-agent="Security Agent"]').dispatch("click");
        await sleep(5);

        assert.equal(dialog().querySelector(".agents-detail-title").textContent, "Security Agent");
        const field = key => dialog().querySelector(`dd[data-field="${key}"]`).textContent;
        assert.equal(field("kind"), "persona");
        assert.equal(field("id"), "security");
        assert.equal(field("model_role"), "L1");
        assert.equal(field("effective_model"), "test-model");

        assert.equal(dialog().querySelector(".agents-actions").children.length, 0, "personas are read-only");
        assert.equal(dialog().querySelector(".agents-edit"), null);
        assert.equal(dialog().querySelector(".agents-reset"), null);
        assert.equal(dialog().querySelector(".agents-delete"), null);
        assert.match(dialog().querySelector(".agents-md").textContent, /No instructions/);

        document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
        await waitFor(() => !document.querySelector(".s-sheet.agents-modal"), { label: "the sheet closing on Escape" });
        assert.equal(document.querySelector(".s-sheet.agents-modal"), null);
        assert.equal(document.querySelectorAll(".s-sheet-backdrop").length, 0);
        assert.equal(backdrops().length, 0);
        assert.equal(document.body.classList.contains("page-open"), false,
            "the phone page state clears with the dialog");
    });
};
