"use strict";

/*
| Console behaviour — stored conversations, settings, MCP, policy, execution and events modals
|
| Runs inside ui.test.js, in order, against the console it booted:
| a test here may rely on what an earlier group left on the page.
*/

const assert = require("assert");
const path = require("path");
/* import() needs a file:// URL: a Windows path (D:\\...) reads as a URL scheme */
const { pathToFileURL } = require("url");
const harness = require("../harness");


module.exports = async function SettingsAndModals({ test, Modal, backdrops, card, console_ }) {

    await test("opening a stored conversation redraws every card", async () => {

        /*
        | The point of storing the streamed events rather than a summary:
        | the same code that draws a live run draws the stored one.
        */

        console_.reply("/api/sessions/s-1", {
            session: {
                id: "s-1",
                title: "an earlier conversation",
                turns: 1,

                messages: [
                    { role: "user", kind: "message", content: "what changed?" },
                    { role: "assistant", kind: "response", content: "two files" }
                ],

                events: [
                    { type: "run:start", task: "what changed?" },
                    {
                        type: "agent:start",
                        agent: "git_analysis",
                        scope: "git_analysis#1",
                        depth: 1,
                        parent: "main_agent",
                        parent_scope: "main_agent",
                        task: "report the repository state"
                    },
                    {
                        type: "hook:start",
                        id: "verify",
                        phase: "after_task",
                        hook_type: "agent"
                    },
                    {
                        type: "hook:end",
                        id: "verify",
                        phase: "after_task",
                        hook_type: "agent",
                        status: "done",
                        ok: true,
                        summary: "stored verification passed"
                    },
                    {
                        type: "tool:graph",
                        agent: "main_agent",
                        graph_id: "graph_9",
                        iteration: 1,
                        shape: "parallel",
                        max_parallel: 8,
                        waves: [["one", "two"]],
                        calls: [
                            { id: "one", name: "git_status", depends_on: [] },
                            { id: "two", name: "git_log", depends_on: [] }
                        ]
                    },
                    {
                        type: "tool:start",
                        agent: "main_agent",
                        graph_id: "graph_9",
                        id: "one",
                        name: "git_status",
                        wave: 0,
                        call_key: "main_agent|graph_9|one",
                        arguments_preview: '{ "cwd": "." }'
                    },
                    {
                        type: "tool:end",
                        agent: "main_agent",
                        graph_id: "graph_9",
                        id: "one",
                        name: "git_status",
                        wave: 0,
                        call_key: "main_agent|graph_9|one",
                        success: true,
                        duration_ms: 7,
                        result_preview: "{}"
                    }
                ],

                calls: [
                    {
                        key: "main_agent|graph_9|one",
                        id: "one",
                        name: "git_status",
                        agent: "main_agent",
                        status: "done",
                        arguments: { cwd: "." },
                        result: {}
                    }
                ]
            }
        });

        /* the server announces the switch, the console loads it */
        console_.send({
            type: "session:switched",
            session: {
                id: "s-1",
                title: "an earlier conversation",
                turns: 1
            }
        });

        await new Promise(resolve => setTimeout(resolve, 5));

        /* the conversation */
        assert.match(
            document.getElementById("chat").textContent,
            /what changed\?/
        );

        /* the execution card */
        const tree =
            card.tree().textContent;

        assert.match(tree, /git_analysis/);
        assert.match(tree, /from main_agent/);
        assert.match(tree, /parallel/);
        assert.match(tree, /git_status/);
        assert.match(tree, /stored verification passed/);

        /* the events card */
        assert.ok(
            card.log().children.length >= 5
        );

        const title = document.getElementById("sessionTitle");
        assert.match(title.textContent, /an earlier conversation/);
        assert.equal(title.getAttribute("title"), title.textContent, "the full title is available when truncated");
    });

    await test("settings open in a modal from the header button", async () => {

        document.getElementById("settingsButton").dispatch("click");

        const dialog =
            [...document.body.children].filter(
                child => child.classList.contains("modal-backdrop")
            )[0].children[0];

        assert.ok(dialog.classList.contains("settings-modal"), "settings modal keeps sticky filter class");
        assert.match(dialog.textContent, /Settings/);
        assert.match(dialog.textContent, /MAX_ITERATIONS/);
        assert.match(dialog.textContent, /applied on next use/);
        const iterTitle = dialog.querySelector('.setting[data-key="MAX_ITERATIONS"] .setting-title');
        assert.ok(iterTitle, "source badge sits beside the title");
        assert.equal(iterTitle.children[0].classList.contains("label"), true);
        assert.equal(iterTitle.children[1].classList.contains("src"), true);
        Modal.closeTop("test");

        console_.reply("/api/models", {
            models: ["main-model"],
            byRole: {
                MAIN: ["main-model"],
                L1: ["main-model", "layer-model"]
            },
            errors: {}
        });
        document.getElementById("llmSettingsButton").dispatch("click");
        const llmDialog =
            [...document.body.children].filter(
                child => child.classList.contains("modal-backdrop")
            )[0].children[0];
        assert.ok(llmDialog.classList.contains("settings-modal"), "LLM settings modal keeps sticky filter class");
        assert.match(llmDialog.textContent, /LLM settings/);
        const llmTitle = llmDialog.querySelector(".setting .setting-title");
        assert.ok(llmTitle && llmTitle.querySelector(".label") && llmTitle.querySelector(".src"), "LLM setting badge sits beside the title");
        const proxyInput = llmDialog.querySelector('.setting[data-key="AGENT_PROXY_URL"] input');
        assert.equal(llmDialog.querySelector('.setting[data-key="AGENT_PROXY_URL"] .label').textContent, "Agent proxy URL", "the whole key, as words");
        assert.equal(proxyInput.type, "text", "the proxy URL is readable; only its password is masked");
        assert.equal(proxyInput.value, "socks5://proxy-user:****@proxy.local:1080");

        const keyRow = llmDialog.querySelector('.setting[data-key="ENDPOINT_MAIN_FALLBACKS"]');
        const keyInput = keyRow.querySelector('input[type="password"]');
        assert.ok(keyInput, "a secret still uses a password input");
        assert.equal(keyInput.value, "", "masked credentials are never written back into the field");
        assert.match(keyInput.placeholder, /enter a replacement/);
        const clearSecret = keyRow.querySelector(".secret-clear");
        assert.ok(clearSecret, "a configured secret can be cleared: emptying the field alone saves nothing");
        assert.equal(llmDialog.querySelector('.setting[data-key="AGENT_PROXY_URL"] .secret-clear'), null);

        clearSecret.dispatch("click");
        await new Promise(resolve => setTimeout(resolve, 0));
        const declineClear = document.querySelector(".modal.confirm-modal");
        assert.ok(declineClear, "clearing a secret asks first");
        [...declineClear.querySelectorAll(".modal-foot button")].find(button => button.textContent === "Cancel").dispatch("click");
        await new Promise(resolve => setTimeout(resolve, 0));
        const clearPosts = () => console_.posted.filter(item => item.url === "/api/settings" && item.body && item.body.key === "ENDPOINT_MAIN_FALLBACKS");
        assert.equal(clearPosts().length, 0, "declined: nothing saved");

        clearSecret.dispatch("click");
        await new Promise(resolve => setTimeout(resolve, 0));
        const acceptClear = document.querySelector(".modal.confirm-modal");
        [...acceptClear.querySelectorAll(".modal-foot button")].find(button => button.textContent === "Clear").dispatch("click");
        await new Promise(resolve => setTimeout(resolve, 0));
        assert.deepEqual(clearPosts().map(item => item.body.value), [""], "Clear saves the secret as empty");
        assert.equal(document.querySelector(".modal.confirm-modal"), null);

        await new Promise(resolve => setTimeout(resolve, 0));
        const modelRequests = console_.posted
            .filter(item => item.url === "/api/models");
        assert.equal(modelRequests.length, 1, "all model rows share one aggregate catalog request");

        const modelRows = [...llmDialog.querySelectorAll(".setting")]
            .filter(row => row.dataset.key.endsWith("_MODEL"));
        /* a model is a button that opens the searchable picker, not a <select> */
        const layerTrigger = modelRows.find(row => row.dataset.key === "ENDPOINT_L1_MODEL").children[1];
        assert.ok(layerTrigger.classList.contains("model-picker-trigger"));
        assert.equal(llmDialog.querySelector('.setting[data-key$="_MODEL"] select'), null, "no model <select> is left");
        layerTrigger.dispatch("click");
        await new Promise(resolve => setTimeout(resolve, 20));
        const picker = document.querySelector(".modal.model-picker-modal");
        assert.ok(picker, "the picker opens over the dialog");
        const optionNames = () => [...picker.querySelectorAll(".model-option")].map(option => option.textContent.trim());
        /* the catalog may still be on its way: the open picker fills in when it lands */
        for (let i = 0; i < 50 && optionNames().length < 1; i++) await new Promise(resolve => setTimeout(resolve, 10));
        const layerOptions = optionNames();
        assert.deepEqual(layerOptions, ["layer-model"], "with no providers, only the value in effect is offered");

        /* each typed letter filters; a tap saves the model for that setting */
        const search = picker.querySelector(".model-picker-search");
        assert.equal(document.activeElement, search, "the search box has the focus");
        search.value = "LAYER";
        search.dispatch("input");
        assert.deepEqual([...picker.querySelectorAll(".model-option")].map(option => option.textContent.trim()).filter(name => !name.startsWith("Use")), layerOptions.filter(name => /layer/i.test(name)));
        search.value = "zz-not-listed";
        search.dispatch("input");
        assert.match(picker.querySelector(".model-picker-note").textContent, /No model matches|0 models/);
        assert.equal(picker.querySelector(".model-option-custom").textContent.trim(), "Use “zz-not-listed”", "a name the catalog lacks can still be used");
        search.value = "main-model";
        search.dispatch("input");
        [...picker.querySelectorAll(".model-option")].find(option => option.textContent.trim() === "Use \u201cmain-model\u201d").dispatch("click");
        await new Promise(resolve => setTimeout(resolve, 0));
        assert.equal(document.querySelector(".modal.model-picker-modal"), null, "choosing closes the picker");
        assert.ok(console_.posted.some(item => item.url === "/api/settings" && item.body?.key === "ENDPOINT_L1_MODEL" && item.body.value === "main-model"), "and saves it for that setting");

        Modal.closeTop("test");

        assert.equal(
            [...document.body.children].filter(
                child => child.classList.contains("modal-backdrop")
            ).length,
            0
        );
    });

    await test("Plan stays beside the conversation on desktop and uses one mobile modal", () => {

        const panel = document.getElementById("planPanel");
        const before = Modal.openCount;
        window.innerWidth = 1280;
        document.getElementById("planButton").dispatch("click");
        assert.equal(Modal.openCount, before, "desktop uses the inline plan panel");

        window.innerWidth = 390;
        document.getElementById("planButton").dispatch("click");
        const backdrop = [...document.body.children].find(child => child.classList.contains("modal-backdrop"));
        const dialog = backdrop.children[0];
        assert.ok(/Plan/.test(dialog.textContent) && dialog.classList.contains("plan-modal"), "the plan dialog is tagged for its scroll rules");
        assert.equal([...dialog.querySelectorAll(".panel")].length, 0, "the plan does not create a second nested card");
        Modal.closeTop("test");
        assert.equal(panel.classList.contains("plan-modal-content"), false);
        window.innerWidth = 1280;
    });


    await test("MCP modal has a raw JSON tab that saves the workspace config", async () => {

        console_.reply("/api/mcp", {
            enabled: true,
            servers: [],
            tools: [],
            problems: [],
            tool_count: 0
        });
        console_.reply("/api/mcp/config", {
            text: '{\n  "mcpServers": {}\n}\n',
            path: "/workspace/.agent/mcp.json", target: "workspace", revision: "workspace-v1"
        });
        console_.reply("PUT /api/mcp/config", { target: "workspace", revision: "workspace-v2" });
        document.getElementById("mcpButton").dispatch("click");
        await new Promise(resolve => setTimeout(resolve, 0));
        await new Promise(resolve => setTimeout(resolve, 0));

        const backdrop = [...document.body.children].find(child => child.classList.contains("modal-backdrop"));
        const dialog = backdrop.children[0];
        const tabs = [...dialog.querySelectorAll(".mcp-tab")];
        assert.deepEqual(tabs.map(tab => tab.textContent.trim()), ["Servers", "Catalogue", "Registry", "Import", "Secrets", "Raw JSON", "Connect"]);
        tabs[5].dispatch("click");

        const textarea = [...dialog.querySelectorAll(".mcp-raw-json")][0];
        assert.ok(textarea.value.includes("mcpServers"));
        textarea.value = '{\n  "mcpServers": {\n    "local": { "command": "node", "args": ["server.js"] }\n  }\n}\n';
        [...dialog.querySelectorAll(".mcp-json-editor")][0].querySelector("button").dispatch("click");
        await new Promise(resolve => setTimeout(resolve, 0));
        await new Promise(resolve => setTimeout(resolve, 0));

        assert.ok(console_.posted.some(item =>
            item.url === "/api/mcp/config" &&
            item.method === "PUT" &&
            item.body &&
            item.body.text.includes('"local"') && item.body.target === "workspace" && item.body.revision === "workspace-v1"
        ));
        console_.reply("PUT /api/mcp/config", { __status: 409, body: { error: "revision changed" } });
        dialog.querySelector(".mcp-json-editor button").dispatch("click");
        await new Promise(resolve => setTimeout(resolve, 0));
        assert.match(dialog.querySelector(".mcp-config-message").textContent, /Reload before saving/);
        assert.equal(dialog.querySelector(".mcp-json-editor button").disabled, true);
        assert.equal(console_.posted.filter(item => item.url === "/api/mcp/config" && item.method === "PUT").at(-1).body.revision, "workspace-v2");
        Modal.closeTop("test");
    });


    await test("MCP OAuth sign-out uses only the selected configured project", async () => {
        const { createExtrasActions } = await import("../../../web/public/app/mcp-extras.js");
        const local = { currentProjectId: "alpha", mcp: { rowErrors: new Map() } };
        const actions = createExtrasActions({ state: local, touch() {}, refreshMcp: async () => {} });
        const server = { name: "fixture", scope: "project", projects: ["alpha"] };
        console_.reply("POST /api/mcp/fixture/oauth/signout", { ok: true });
        const count = () => console_.posted.filter(item => item.url === "/api/mcp/fixture/oauth/signout");
        const before = count().length;
        await actions.signOut(server, null);
        await actions.signOut(server, "beta");
        assert.equal(count().length, before);
        await actions.signOut(server, "alpha");
        assert.deepEqual(count().at(-1).body, { project_id: "alpha" });
        await actions.signOut({ name: "fixture", scope: "global" }, null);
        assert.deepEqual(count().at(-1).body, {});
    });


    await test("MCP Connect tab: the address, a ready setup per client and what an external agent may do", async () => {

        const tick = () => new Promise(resolve => setTimeout(resolve, 0));
        console_.reply("/api/mcp", {
            enabled: true, servers: [], tools: [], problems: [], tool_count: 0,
            serve: { enabled: true, path: "/mcp", workspace: "write", groups: { read: ["fs_read", "git_diff"], write: ["fs_write"], exec: [] } }
        });
        console_.reply("/api/mcp/config", { text: '{\n  "mcpServers": {}\n}\n', path: "/workspace/.agent/mcp.json" });
        document.getElementById("mcpButton").dispatch("click");
        await tick();
        await tick();

        const dialog = backdrops().at(-1).children[0];
        [...dialog.querySelectorAll(".mcp-tab")].find(tab => tab.textContent.trim() === "Connect").dispatch("click");
        await tick();

        const panel = dialog.querySelector(".mcp-connect");
        assert.ok(panel, "the Connect panel is drawn");
        assert.match(panel.querySelector(".mcp-connect-endpoint").textContent, /\/mcp$/);
        assert.match(panel.querySelector(".mcp-connect-snippet pre").textContent, /claude mcp add --transport http structured-ai .*\/mcp/);
        assert.match(panel.querySelector(".mcp-connect-snippet pre").textContent, /\$STRUCTURED_AI_TOKEN/, "the token stays in the environment");

        const clients = [...panel.querySelectorAll(".mcp-connect-clients .chip")];
        assert.deepEqual(clients.map(chip => chip.textContent.trim()), ["Claude Code", "Codex", "Cursor", "Other (stdio)"]);
        clients[1].dispatch("click");
        await tick();
        assert.match(dialog.querySelector(".mcp-connect-snippet pre").textContent, /bearer_token_env_var = "STRUCTURED_AI_TOKEN"/);

        const groups = [...dialog.querySelectorAll(".mcp-connect-groups li[data-group]")].map(item => item.getAttribute("data-group"));
        assert.deepEqual(groups, ["read", "write"], "only the groups offered at this access level");
        assert.ok(dialog.querySelector(".mcp-connect").textContent.includes("write"));
        assert.equal(dialog.querySelector(".mcp-connect-off"), null);

        Modal.closeTop("test");
    });


    await test("MCP panel: per-tool switches, read/write approval, sign-in, import and the registry warning (group 6)", async () => {

        const tick = () => new Promise(resolve => setTimeout(resolve, 0));
        const server = {
            name: "gh",
            transport: "http",
            state: "ready",
            enabled: true,
            tool_count: 2,
            capabilities: ["tools", "prompts"],
            connection: { url: "https://gh.example/mcp" },
            stats: {},
            reconnect: {},
            approval: { read: "inherit", write: "inherit" },
            oauth: { signed_in: false },
            tools: [
                { name: "list_issues", description: "List issues", read_only: true, enabled: true },
                { name: "create_issue", description: "Create an issue", read_only: false, enabled: true }
            ]
        };

        console_.reply("/api/mcp", { enabled: true, servers: [server], tools: [], problems: [], tool_count: 2 });
        console_.reply("/api/mcp/config", { text: '{\n  "mcpServers": {}\n}\n', path: "/workspace/.agent/mcp.json" });
        console_.reply("/api/mcp/gh/controls", { ok: true, overrides: { disabled_tools: ["create_issue"] } });
        console_.reply("/api/mcp/import/preview", {
            client: "Claude Desktop",
            entries: [
                { name: "files", status: "new", definition: { command: "npx" } },
                { name: "gh", status: "conflict", definition: { command: "npx" } }
            ]
        });

        document.getElementById("mcpButton").dispatch("click");
        await tick();
        await tick();

        const dialog = backdrops().at(-1).children[0];
        const row = dialog.querySelector(".mcp-server");

        assert.ok(row.textContent.includes("sign-in needed"), "an OAuth server without a token says so");

        const expand = [...row.querySelectorAll("button")].find(button => button.textContent.includes("Tools & approval"));
        expand.dispatch("click");
        await tick();

        const switches = [...dialog.querySelectorAll(".mcp-tool-switches input")];
        assert.equal(switches.length, 2);
        assert.ok(dialog.querySelector(".mcp-tool-switches").textContent.includes("write"));

        switches[1].checked = false;
        switches[1].dispatch("change");
        await tick();

        assert.ok(console_.posted.some(item =>
            item.url === "/api/mcp/gh/controls" && item.method === "PATCH" &&
            item.body && item.body.tool === "create_issue" && item.body.enabled === false
        ), "the switch is sent");

        const writeApproval = [...dialog.querySelectorAll(".mcp-approval select")][1];
        writeApproval.value = "always";
        writeApproval.dispatch("change");
        await tick();

        assert.ok(console_.posted.some(item =>
            item.url === "/api/mcp/gh/controls" && item.body && item.body.approval &&
            item.body.approval.write === "always" && item.body.approval.read === "inherit"
        ), "write approval is set on its own");

        const tabs = [...dialog.querySelectorAll(".mcp-tab")];

        tabs.find(tab => tab.textContent.trim() === "Registry").dispatch("click");
        await tick();
        const warning = dialog.querySelector(".mcp-trust-warning");
        assert.ok(warning && /not reviewed/.test(warning.textContent), "the trust warning comes first");

        tabs.find(tab => tab.textContent.trim() === "Import").dispatch("click");
        await tick();
        const text = dialog.querySelector(".mcp-import-text");
        text.value = '{"mcpServers": {"files": {"command": "npx"}}}';
        text.dispatch("input");
        [...dialog.querySelectorAll(".mcp-import button")].find(button => button.textContent.trim() === "Preview").dispatch("click");
        await tick();
        await tick();

        assert.ok(console_.posted.some(item => item.url === "/api/mcp/import/preview" && item.body && item.body.text.includes("files")));
        const preview = dialog.querySelector(".mcp-import-preview");
        assert.ok(preview.textContent.includes("1 new") && preview.textContent.includes("1 conflicting"), preview.textContent);
        assert.equal(preview.querySelectorAll("select").length, 1, "only the conflict asks what to do");

        Modal.closeTop("test");
    });


    await test("settings read as sentences: a switch for a boolean, tabs for a short choice, cards for a longer one", async () => {

        const original = (await (await fetch("/api/settings")).json()).settings;
        const extra = [
            { key: "PLAN_AUTOROUTE", group: "planning", type: "boolean", value: false, source: "default", description: "Route big tasks through a plan." },
            { key: "HOOKS_ON_FAILURE", group: "hooks", type: "enum", values: ["report", "stop"], value: "report", source: "default", description: "What a failing hook does." },
            { key: "MCP_EXPOSE_TOOLS", group: "mcp", type: "enum", values: ["namespaced", "gateway", "both"], value: "gateway", source: "default", description: "How MCP tools reach the model." },
            { key: "GIT_TIMEOUT_MS", group: "tools", type: "number", value: 1000, source: "default", description: "Git timeout." }
        ];
        console_.reply("GET /api/settings", { settings: [...original, ...extra] });

        try {
            document.getElementById("settingsButton").dispatch("click");
            await new Promise(resolve => setTimeout(resolve, 0));
            const dialog = backdrops().at(-1).children[0];
            const row = key => dialog.querySelector(`.setting[data-key="${key}"]`);

            assert.equal(row("MAX_ITERATIONS").querySelector(".label").textContent, "Max iterations", "a readable title");
            assert.equal(row("MAX_ITERATIONS").querySelector(".setting-key").textContent, "MAX_ITERATIONS", "the key stays in the row (hidden by CSS) for the filter");
            assert.equal(row("MAX_ITERATIONS").querySelector(".label").getAttribute("title"), "MAX_ITERATIONS", "the key shows on hover");
            assert.equal(row("GIT_TIMEOUT_MS").querySelector(".label").textContent, "Git timeout (ms)");
            assert.ok(row("MAX_ITERATIONS").closest(".group-card"), "each group is one card");

            const toggle = row("PLAN_AUTOROUTE").querySelector('button[role="switch"]');
            assert.ok(toggle, "a boolean is a switch");
            assert.equal(toggle.getAttribute("aria-checked"), "false");
            assert.equal(row("PLAN_AUTOROUTE").querySelector("select"), null);
            toggle.dispatch("click");
            await new Promise(resolve => setTimeout(resolve, 0));
            assert.ok(console_.posted.some(item => item.url === "/api/settings" && item.body?.key === "PLAN_AUTOROUTE" && item.body.value === "true"), "the switch saves true");

            const segments = [...row("HOOKS_ON_FAILURE").querySelectorAll('.segmented [role="radio"]')];
            assert.deepEqual(segments.map(item => item.textContent), ["report", "stop"], "a short choice is a row of tabs");
            assert.equal(segments[0].getAttribute("aria-checked"), "true");
            segments[1].dispatch("click");
            await new Promise(resolve => setTimeout(resolve, 0));
            assert.ok(console_.posted.some(item => item.body?.key === "HOOKS_ON_FAILURE" && item.body.value === "stop"));

            const cards = [...row("MCP_EXPOSE_TOOLS").querySelectorAll('.radio-cards [role="radio"]')];
            assert.equal(cards.length, 3, "a longer choice is radio cards");
            assert.equal(cards.find(item => item.getAttribute("aria-checked") === "true").textContent.trim(), "gateway");

            /* arrow keys move the choice, as in a native radio group */
            cards[1].closest('[role="radiogroup"]').dispatch("keydown", { key: "ArrowDown", target: cards[1] });
            await new Promise(resolve => setTimeout(resolve, 0));
            assert.ok(console_.posted.some(item => item.body?.key === "MCP_EXPOSE_TOOLS" && item.body.value === "both"));

            Modal.closeTop("test");
        } finally {
            console_.reply("GET /api/settings", { settings: original });
        }
    });

    await test("Settings draws the runtime policy controls from the header's state", async () => {

        const home = document.getElementById("policyHome");
        const approvalMode = document.getElementById("approvalMode");
        const autoContinue = document.getElementById("autoContinue");

        assert.equal(home.children.length, 1, "until done mirror stays in policyHome");
        assert.ok(document.querySelector(".composer-tools #approvalMode"), "approval/plan mode lives next to Changes and Review");
        const toolsRow = document.querySelector(".composer-tools");
        assert.ok(toolsRow.children[0].contains(approvalMode), "Mode is the first control in the tools row");
        assert.deepEqual(
            [...toolsRow.children].map(child => child.id || (child.classList.contains("composer-mode") ? "mode" : child.tagName)),
            ["mode", "taskChangesButton", "reviewButton", "correctButton"],
            "the tools row reads Mode, Changes, Review, then the Correct now icon"
        );
        assert.deepEqual([...approvalMode.options].map(option => option.value), ["auto", "prompt", "deny", "plan"]);

        /* the box holds the attachments, the text and the tools row; Run,
           Attach and Options are icons beside it, outside the box */
        const box = document.querySelector(".composer-box");
        assert.deepEqual([...box.children].map(child => child.id || child.className), ["attachmentList", "task", "mentionList", "composer-tools"]);
        const send = document.querySelector(".composer-send");
        assert.equal(send.parentElement, box.parentElement, "the icons are beside the box");
        assert.deepEqual([...send.children].map(child => child.id || child.firstElementChild.id), ["composerPaletteButton", "composerOptionsToggle", "attachFilesButton", "runButton"], "Run is last, at the bottom (wrapped with its timer)");
        assert.equal(document.getElementById("composerPaletteButton").getAttribute("aria-label"), "Command palette");
        assert.ok([...send.querySelectorAll("button")].every(child => child.classList.contains("icon-button")));
        assert.equal(document.getElementById("composerOptionsToggle").getAttribute("aria-label"), "Options");

        /* the header is one row: the name, then health and the run status */
        const brand = document.querySelector(".brand");
        assert.deepEqual([...brand.children].filter(child => child.id !== "mobileMenuToggle").map(child => child.id || child.className), ["brand-home", "gatewayHealth", "statusText", "sandboxModeChip"], "then the Test mode badge button (hidden outside test mode)");
        /* the name is the logo, one image per theme, linking home */
        const logo = brand.querySelector(":scope > a.brand-home");
        assert.equal(logo.getAttribute("href"), "/");
        assert.equal(logo.textContent.trim(), "");
        assert.deepEqual([...logo.querySelectorAll("img")].map(img => img.getAttribute("src")), ["/assets/brand/light-logo.webp", "/assets/brand/dark-logo.webp"]);
        /* small even before a stylesheet arrives; brand.css shows only the theme's own image */
        for (const img of logo.querySelectorAll("img")) assert.equal(img.getAttribute("width"), "40");
        const fs = require("fs");
        const path = require("path");
        const publicDir = path.join(__dirname, "..", "..", "..", "web", "public");
        const brandCss = fs.readFileSync(path.join(publicDir, "styles", "brand.css"), "utf8");
        assert.match(brandCss, /\.console-login \{ align-content: flex-start; \}/);
        assert.match(brandCss, /\.console-login-logo \{[^}]*margin: 50px 0 30px 0;/);
        assert.match(brandCss, /\.brand-logo \{[^}]*width: 40px;[^}]*height: 40px;/);
        /* which logo each theme shows is measured in Chrome (test/browser/theme-switch.test.js) */
        for (const page of ["index.html", "home.html"]) {
            const source = fs.readFileSync(path.join(publicDir, page), "utf8");
            assert.match(source, /<link rel="stylesheet" href="\/styles\/brand\.css">/, `${page} loads brand.css`);
            assert.equal((source.match(/class="brand-logo brand-logo-(light|dark)"[^>]*width="40" height="40"/g) || []).length, 2, `${page}: two 40px logos`);
            assert.doesNotMatch(source, /<strong[^>]*>\s*<a class="brand-home"/, `${page}: the logo is not inside <strong>`);
            /* the sign-in card shows the large logo instead of a title and a sentence */
            assert.equal((source.match(/class="console-login-logo-image brand-logo-(light|dark)"[^>]*width="180" height="180"/g) || []).length, 2, `${page}: the 180px logo on the sign-in page`);
            assert.match(source, /<section id="consoleLogin" class="console-login" hidden>\s*<!--[^>]*-->\s*<div class="console-login-logo"[^>]*>.*<\/div>\s*<form id="consoleLoginForm"/, `${page}: the logo sits above the card, outside the form`);
            assert.doesNotMatch(source, /id="consoleLogin"[^>]*style=/, "no inline style: the CSP allows only stylesheets");
            assert.doesNotMatch(source, /Enter the web console password to continue/);
        }
        for (const gone of ["model", "turns", "autoSwitchStatus", "statusDot"]) {
            assert.equal(document.getElementById(gone), null, `#${gone} is no longer in the header`);
        }
        assert.equal(document.querySelector(".status-strip"), null);

        document.getElementById("settingsButton").dispatch("click");

        const dialog = backdrops().at(-1).children[0];

        assert.equal(home.children.length, 1, "the hidden mirror stays where it is");
        assert.equal(document.querySelectorAll("#approvalMode").length, 1, "ids stay unique");
        assert.equal(dialog.querySelectorAll(".policy-row").length, 1, "only UNTIL_DONE remains in Settings runtime policy");

        const settings = dialog.querySelector(".settings");
        assert.ok(settings.children[0].classList.contains("filter"), "filter remains first");
        assert.equal(settings.querySelector(".runtime-policy-settings h3").textContent, "runtime policy");

        const untilDoneRow = dialog.querySelector('.policy-row[data-key="UNTIL_DONE"]');
        assert.ok(untilDoneRow, "UNTIL_DONE row exists");

        const untilDoneSwitch = untilDoneRow.querySelector('button[role="switch"]');
        assert.ok(untilDoneSwitch, "a boolean is a switch, not a true/false list");
        assert.equal(untilDoneSwitch.getAttribute("aria-checked"), autoContinue.checked ? "true" : "false");

        /* a change in the modal is the same action as changing #autoContinue */
        const nextAuto = !autoContinue.checked;
        untilDoneSwitch.dispatch("click");
        await new Promise(resolve => setTimeout(resolve, 0));

        assert.ok(
            console_.posted.some(item => item.url === "/api/settings" && item.body && item.body.key === "AUTO_CONTINUE" && item.body.value === nextAuto),
            "the change is sent"
        );
        assert.equal(autoContinue.checked, nextAuto, "and the header mirror follows");

        /* changing #approvalMode in composer sends /api/approval-mode */
        const nextMode = approvalMode.value === "deny" ? "prompt" : "deny";
        approvalMode.value = nextMode;
        approvalMode.dispatch("change");
        await new Promise(resolve => setTimeout(resolve, 0));
        assert.ok(
            console_.posted.some(item => item.url === "/api/approval-mode" && item.body && item.body.mode === nextMode),
            "composer approval mode change is sent"
        );

        /* the filter hides the policy group when it does not match */
        const filter = settings.children[0];
        filter.value = "max_iter";
        filter.dispatch("input");
        assert.equal(settings.querySelector(".runtime-policy-settings").hidden, true);
        filter.value = "until";
        filter.dispatch("input");
        assert.equal(settings.querySelector(".runtime-policy-settings").hidden, false);
        assert.equal(untilDoneRow.hidden, false);

        Modal.closeTop("test");

        assert.equal(home.children.length, 1);
        assert.ok(document.getElementById("autoContinue").isConnected, "the header controls never left");

        /* reopening draws the row again */
        document.getElementById("settingsButton").dispatch("click");
        assert.equal(backdrops().at(-1).querySelectorAll(".policy-row").length, 1);
        Modal.closeTop("test");
        assert.equal(backdrops().length, 0);
    });

    await test("execution and events open as modals from the header", () => {

        document.getElementById("executionButton").dispatch("click");

        let backdrops =
            [...document.body.children].filter(
                child => child.classList.contains("modal-backdrop")
            );

        assert.equal(backdrops.length, 1);
        assert.match(backdrops[0].textContent, /Execution/);

        Modal.closeTop("test");

        backdrops =
            [...document.body.children].filter(
                child => child.classList.contains("modal-backdrop")
            );

        assert.equal(backdrops.length, 0);

        document.getElementById("eventsButton").dispatch("click");

        backdrops =
            [...document.body.children].filter(
                child => child.classList.contains("modal-backdrop")
            );

        assert.equal(backdrops.length, 1);
        assert.match(backdrops[0].textContent, /Events/);

        Modal.closeTop("test");
    });

    await test("the header menu is grouped by use (work, monitor, configure, account) and ends with Sign out", async () => {

        const nav = document.querySelector("#consoleMenu .bar-nav");
        const layout = [...nav.children].map(child => child.classList.contains("bar-nav-sep") ? `— ${child.dataset.label}` : child.id);
        assert.deepEqual(layout, [
            "— Work", "commandPaletteButton", "historyButton", "discussionButton", "templatesButton", "filesButton", "terminalButton", "processesButton", "previewButton", "schedulesButton",
            "— Monitor", "planButton", "executionButton", "eventsButton", "logsButton", "usageButton", "systemButton",
            "— Configure", "settingsButton", "llmSettingsButton", "mcpButton", "skillsButton", "agentsButton", "themeButton", "notificationsButton",
            "— Account", "logoutButton"
        ]);
        for (const sep of nav.querySelectorAll(".bar-nav-sep")) {
            assert.equal(sep.getAttribute("role"), "separator");
            assert.equal(sep.getAttribute("aria-label"), sep.dataset.label, "a screen reader hears the group name");
        }
        assert.ok(nav.querySelector(".bar-nav-sep").classList.contains("first"), "the first group has no rule above it");
        assert.equal(document.getElementById("logoutButton").textContent.trim(), "Sign out");
    });

    await test("Sign out asks first, revokes the session on the server, forgets in-memory credentials and reloads", async () => {

        const button = document.getElementById("logoutButton");
        const logoutPosts = () => console_.posted.filter(call => call.url === "/auth/logout");
        const reloads = [];
        location.replace = target => reloads.push(target);
        try {
            /* cancel keeps everything */
            button.dispatch("click");
            await new Promise(resolve => setTimeout(resolve, 10));
            let confirm = document.querySelector(".modal.confirm-modal");
            assert.ok(confirm, "Sign out opens a confirmation");
            assert.match(confirm.textContent, /keep running on the server/);
            [...confirm.querySelectorAll(".modal-foot button")].find(b => b.textContent === "Cancel").dispatch("click");
            await new Promise(resolve => setTimeout(resolve, 10));
            assert.deepEqual([logoutPosts().length, reloads.length], [0, 0], "cancelled: nothing sent, no reload");

            /* a failed request keeps the operator signed in and says so */
            console_.reply("POST /auth/logout", { __status: 500, body: { error: "boom" } });
            button.dispatch("click");
            await new Promise(resolve => setTimeout(resolve, 10));
            confirm = document.querySelector(".modal.confirm-modal");
            [...confirm.querySelectorAll(".modal-foot button")].find(b => b.textContent === "Sign out").dispatch("click");
            await new Promise(resolve => setTimeout(resolve, 20));
            assert.equal(logoutPosts().length, 1);
            assert.equal(reloads.length, 0, "no reload when the server did not sign out");
            assert.match([...document.querySelectorAll(".s-toast-error")].at(-1).textContent, /Sign out failed: request failed \(500\)/);
            assert.doesNotMatch(document.getElementById("chat").textContent, /Sign out failed/, "not in the conversation");

            /* confirmed: POST /auth/logout, credentials forgotten, page reloaded without its query */
            console_.reply("POST /auth/logout", { ok: true, revoked: true });
            window.__structuredAiConsoleSession = "in-memory-session";
            location.pathname = "/projects/demo";
            button.dispatch("click");
            await new Promise(resolve => setTimeout(resolve, 10));
            confirm = document.querySelector(".modal.confirm-modal");
            assert.ok(confirm.querySelector(".modal-foot button.danger"), "the confirm button is marked as a danger action");
            [...confirm.querySelectorAll(".modal-foot button")].find(b => b.textContent === "Sign out").dispatch("click");
            await new Promise(resolve => setTimeout(resolve, 20));
            assert.equal(logoutPosts().length, 2);
            assert.equal(logoutPosts().at(-1).method, "POST");
            assert.equal(window.__structuredAiConsoleSession, undefined, "the in-memory session is forgotten");
            assert.deepEqual(reloads, ["/projects/demo"], "reloads the same page without ?token=");
            assert.equal(backdrops().length, 0);
        } finally {
            delete location.replace;
            location.pathname = "/";
            delete window.__structuredAiConsoleSession;
        }
    });

    await test("command palette opens via button and keyboard, filters commands, and executes action", async () => {

        const paletteBtn = document.getElementById("commandPaletteButton");
        assert.ok(paletteBtn, "command palette button is present in bar-nav");

        /* the composer's icon opens the same palette */
        document.getElementById("composerPaletteButton").dispatch("click");
        assert.equal(backdrops().length, 1);
        assert.match(backdrops()[0].children[0].textContent, /Command Palette/);
        Modal.closeTop("test");
        assert.equal(backdrops().length, 0);

        paletteBtn.dispatch("click");
        let activeBackdrops = backdrops();
        assert.equal(activeBackdrops.length, 1);
        let dialog = activeBackdrops[0].children[0];
        assert.match(dialog.textContent, /Command Palette/);

        const input = dialog.querySelector(".palette-input");
        assert.ok(input, "palette search input is present");

        const list = dialog.querySelector(".palette-list");
        assert.ok(list, "palette command list is present");
        const initialCount = list.children.length;
        assert.ok(initialCount >= 15, "commands list has all navigation and action items");

        /* test search filtering */
        input.value = "History";
        input.dispatch("input");
        assert.equal(list.children.length, 1, "filtered down to 1 item");
        assert.match(list.children[0].textContent, /History/);

        /* test empty search */
        input.value = "xyznonexistentcommand";
        input.dispatch("input");
        assert.equal(list.children.length, 0);
        const empty = dialog.querySelector(".palette-empty");
        assert.equal(empty.hidden, false);

        /* reset search and test arrow navigation */
        input.value = "";
        input.dispatch("input");
        assert.equal(list.children.length, initialCount);

        input.dispatch("keydown", { key: "ArrowDown" });
        assert.ok(list.children[1].classList.contains("active"), "ArrowDown moves active item");

        /* close palette */
        Modal.closeTop("test");
        assert.equal(backdrops().length, 0);

        /* test opening via Ctrl+K */
        document.dispatch("keydown", { key: "k", ctrlKey: true });
        assert.equal(backdrops().length, 1);
        assert.match(backdrops()[0].textContent, /Command Palette/);
        Modal.closeTop("test");
    });

    await test("MCP view supports custom arbitrary headers for remote transports", async () => {

        const { parseHeadersInput, connectBody } = await import(pathToFileURL(path.join(harness.PUBLIC_DIR, "app", "mcp-view.js")).href);

        /* JSON headers */
        const parsedJson = parseHeadersInput('{"X-API-Key": "secret123", "Authorization": "Bearer token456"}');
        assert.deepEqual(parsedJson, {
            "X-API-Key": "secret123",
            "Authorization": "Bearer token456"
        });

        /* Line-based headers with : and = */
        const parsedLines = parseHeadersInput("# comments\nHeader-A: valA\nHeader-B = valB\n\n");
        assert.deepEqual(parsedLines, {
            "Header-A": "valA",
            "Header-B": "valB"
        });

        /* empty input returns undefined */
        assert.equal(parseHeadersInput(""), undefined);
        assert.equal(parseHeadersInput("   "), undefined);

        /* test connectBody with headers element and interactive header rows */
        const form = document.createElement("form");
        const transportInput = document.createElement("input");
        transportInput.name = "transport";
        transportInput.value = "http";
        const nameInput = document.createElement("input");
        nameInput.name = "name";
        nameInput.value = "remote-test";
        const urlInput = document.createElement("input");
        urlInput.name = "url";
        urlInput.value = "https://example.com/mcp";
        const headersInput = document.createElement("textarea");
        headersInput.name = "headers";
        headersInput.value = "X-Custom: hello\nX-Tenant: 42";

        form.append(transportInput, nameInput, urlInput, headersInput);
        const body = connectBody(form);
        assert.equal(body.name, "remote-test");
        assert.equal(body.transport, "http");
        assert.deepEqual(body.headers, {
            "X-Custom": "hello",
            "X-Tenant": "42"
        });

        /* interactive key/value builder in the live MCP modal for http, sse, websocket */
        console_.reply("/api/mcp", { enabled: true, servers: [], tools: [], problems: [], tool_count: 0 });
        console_.reply("/api/mcp/config", { text: '{\n  "mcpServers": {}\n}\n', path: "/workspace/.agent/mcp.json" });
        document.getElementById("mcpButton").dispatch("click");
        await new Promise(resolve => setTimeout(resolve, 0));
        await new Promise(resolve => setTimeout(resolve, 0));

        const dialog = backdrops().at(-1).children[0];
        const transportSelect = dialog.querySelector('.mcp-add select[name="transport"]');
        for (const kind of ["http", "sse", "websocket"]) {
            transportSelect.value = kind;
            transportSelect.dispatch("change");
            const field = dialog.querySelector(".mcp-headers-field");
            assert.equal(field.hidden, false, `custom headers field is open in ${kind} mode`);
            assert.ok(field.querySelector(".mcp-header-add"), `+ Add header button shown in ${kind} mode`);
        }
        dialog.querySelector(".mcp-header-add").dispatch("click");
        assert.equal(dialog.querySelectorAll(".mcp-header-row").length, 2, "adds a second interactive header row");
        const rows = [...dialog.querySelectorAll(".mcp-header-row")];
        rows[0].querySelector("input[data-header-key]").value = "X-Custom-Header";
        rows[0].querySelector("input[data-header-val]").value = "alpha";
        rows[1].querySelector("input[data-header-key]").value = "Sec-WebSocket-Protocol";
        rows[1].querySelector("input[data-header-val]").value = "custom-mcp";
        const built = connectBody(dialog.querySelector("form.mcp-add"));
        assert.deepEqual(built.headers, {
            "X-Custom-Header": "alpha",
            "Sec-WebSocket-Protocol": "custom-mcp"
        });
        Modal.closeTop("test");
    });

    await test("extensible slash command service supports custom providers, autocomplete and composer execution", async () => {

        const {
            createSlashCommandRegistry,
            registerCommand,
            registerCommandProvider,
            executeSlashCommand
        } = await import(pathToFileURL(path.join(harness.PUBLIC_DIR, "app", "slash-commands.js")).href);

        /* isolated registry extensibility */
        const registry = createSlashCommandRegistry();
        let ran = null;
        const removeCustom = registry.register({
            name: "deploy",
            aliases: ["ship"],
            description: "Trigger deployment",
            category: "Custom",
            acceptsArgs: true,
            execute: args => { ran = args; return "ok"; }
        });
        const removeProvider = registry.registerProvider(async () => [
            { name: "team:standup", description: "Dynamic team command", execute: () => "standup" }
        ]);

        const matches = await registry.match("dep");
        assert.equal(matches[0].path, "/deploy");
        const providerMatches = await registry.match("team");
        assert.equal(providerMatches[0].path, "/team:standup");

        const execAlias = await registry.execute("/ship prod");
        assert.equal(execAlias.handled, true);
        assert.equal(execAlias.ok, true);
        assert.equal(ran, "prod");

        const pathLike = await registry.execute("/app/applet/file.js");
        assert.equal(pathLike.handled, false, "file paths pass through as normal messages");

        const unknown = await registry.execute("/doesnotexist");
        assert.equal(unknown.handled, true);
        assert.equal(unknown.ok, false);
        assert.match(unknown.error, /Unknown command/);

        removeCustom();
        removeProvider();
        assert.equal((await registry.get("deploy")), null);

        /* live console registration & composer integration */
        const cleanup = registerCommand({
            name: "ping-test",
            description: "Test custom command",
            execute: args => `pong:${args}`
        });
        const cleanupProv = registerCommandProvider(() => []);
        try {
            const customRes = await executeSlashCommand("/ping-test hello");
            assert.equal(customRes.ok, true);
            assert.equal(customRes.value, "pong:hello");

            const task = document.getElementById("task");
            const form = document.getElementById("taskForm");
            const beforeTasks = console_.posted.filter(item => item.url.includes("/tasks")).length;

            /* /help prints commands into chat without hitting /api/tasks */
            task.value = "/help";
            form.dispatch("submit");
            await new Promise(resolve => setTimeout(resolve, 10));
            assert.equal(console_.posted.filter(item => item.url.includes("/tasks")).length, beforeTasks);
            assert.match(document.getElementById("chat").textContent, /Available commands/);
            assert.equal(task.value, "", "composer input clears after slash command runs");

            /* /mode changes the composer mode */
            task.value = "/mode deny";
            form.dispatch("submit");
            await new Promise(resolve => setTimeout(resolve, 10));
            assert.equal(document.getElementById("approvalMode").value, "deny");
            assert.ok(console_.posted.some(item => item.url === "/api/approval-mode" && item.body?.mode === "deny"));

            /* typing /hist opens slash autocomplete */
            task.value = "/hist";
            task.selectionStart = 5;
            task.dispatch("input");
            await new Promise(resolve => setTimeout(resolve, 110));
            const mentionList = document.getElementById("mentionList");
            assert.equal(mentionList.hidden, false);
            assert.match(mentionList.textContent, /\/history/);
        } finally {
            cleanup();
            cleanupProv();
        }
    });

    await test("task templates service saves, searches, loads, edits, and deletes reusable task descriptions", async () => {

        const {
            createTaskTemplateService
        } = await import(pathToFileURL(path.join(harness.PUBLIC_DIR, "app", "task-templates.js")).href);

        /* isolated unit service */
        const memStore = new Map();
        const adapter = {
            getItem: k => (memStore.has(k) ? memStore.get(k) : null),
            setItem: (k, v) => memStore.set(k, String(v)),
            removeItem: k => memStore.delete(k)
        };
        const svc = createTaskTemplateService({ storage: adapter });
        assert.throws(() => svc.save({ name: "", content: "abc" }), /name is required/);
        assert.throws(() => svc.save({ name: "Empty", content: "   " }), /cannot be empty/);

        const created = svc.save({
            name: "Bug Triage",
            category: "Debug",
            description: "Investigate failing specs",
            content: "Run the failing suite and summarize root cause.",
            mode: "prompt",
            effort: "high"
        });
        assert.ok(created.id.startsWith("tpl-bug-triage-"));
        assert.throws(() => svc.save({ name: "bug triage", content: "dup" }), /already exists/);
        assert.equal(svc.search("failing").length, 1);

        const exported = svc.exportJson();
        assert.ok(exported.includes("Bug Triage"));
        const parsed = JSON.parse(exported);
        assert.equal(parsed.version, 1);
        assert.equal(parsed.templates.length, 1);

        const imported = svc.importJson(JSON.stringify({
            templates: [
                { name: "Code Review", content: "Check types and tests.", category: "Review" }
            ]
        }));
        assert.equal(imported.imported, 1);
        assert.equal(svc.list().length, 2);
        assert.equal(svc.get("Code Review").category, "Review");

        assert.throws(() => svc.importJson("not-json"), /Invalid JSON format/);
        assert.throws(() => svc.importJson(JSON.stringify([])), /No templates found/);

        svc.remove(svc.get("Code Review").id);

        /* sample templates: seeded once per storage, re-added only on request, never duplicated */
        const { SAMPLE_TASK_TEMPLATES, SAMPLES_SEEDED_KEY, seedSampleTemplates } =
            await import(pathToFileURL(path.join(harness.PUBLIC_DIR, "app", "task-template-samples.js")).href);
        assert.ok(SAMPLE_TASK_TEMPLATES.length >= 5, "a useful starter set ships");
        for (const sample of SAMPLE_TASK_TEMPLATES) {
            assert.ok(sample.id.startsWith("tpl-sample-") && sample.name && sample.content.trim() && sample.category, `${sample.id} is complete`);
            assert.ok(["auto", "prompt", "deny", "plan"].includes(sample.mode), `${sample.id} has a valid mode`);
            assert.ok(["inherit", "low", "medium", "high", "xhigh"].includes(sample.effort), `${sample.id} has a valid effort`);
        }
        const seedStore = new Map();
        const seedAdapter = {
            getItem: k => (seedStore.has(k) ? seedStore.get(k) : null),
            setItem: (k, v) => seedStore.set(k, String(v)),
            removeItem: k => seedStore.delete(k)
        };
        const seeded = createTaskTemplateService({ storage: seedAdapter });
        seeded.save({ name: "Review changes", content: "my own review prompt" });
        assert.equal(seedSampleTemplates({ service: seeded, storage: seedAdapter }), SAMPLE_TASK_TEMPLATES.length - 1, "first visit seeds, skipping a name the operator already uses");
        assert.equal(seeded.get("Review changes").content, "my own review prompt", "the operator's template is kept");
        assert.equal(seedStore.get(SAMPLES_SEEDED_KEY), "1");
        seeded.remove("tpl-sample-security-audit");
        assert.equal(seedSampleTemplates({ service: seeded, storage: seedAdapter }), 0, "a deleted sample does not come back on the next load");
        assert.equal(seeded.get("tpl-sample-security-audit"), null);
        assert.equal(seedSampleTemplates({ service: seeded, storage: seedAdapter, force: true }), 1, "force re-adds only what is missing");
        assert.equal(seeded.list().length, SAMPLE_TASK_TEMPLATES.length);
        assert.equal(seeded.get("tpl-sample-fix-failing-tests").mode, "prompt");

        const used = svc.recordUse(created.id);
        assert.equal(used.usageCount, 1);
        assert.equal(svc.remove(created.id), true);
        assert.equal(svc.list().length, 0);

        /* live Templates modal + header dropdown menu button + New/Edit Template modal + slash integration */
        const task = document.getElementById("task");
        task.value = "Audit auth middleware and write regression tests.";

        assert.equal(document.getElementById("templatesDropdown"), null, "templates dropdown element removed");
        const templatesBtn = document.getElementById("templatesButton");
        assert.ok(templatesBtn, "templates button exists");
        assert.ok(templatesBtn.closest("#consoleMenu .bar-nav"), "templates button lives inside the header dropdown menu");

        templatesBtn.dispatch("click");
        assert.equal(backdrops().length, 1, "clicking Templates opens the Templates modal");
        const templatesDialog = () => document.querySelector(".modal.templates-modal");
        let listModal = templatesDialog();
        assert.ok(listModal, "Templates modal rendered");
        assert.match(listModal.textContent, /Task Templates/);
        assert.ok(listModal.querySelector(".template-new-btn"), "New template button lives inside the Templates modal");

        /* clicking New template opens separate editor modal on top */
        listModal.querySelector(".template-new-btn").dispatch("click");
        assert.equal(backdrops().length, 2, "New Template modal opens above Templates modal");
        const dialog = [...document.body.children]
            .filter(child => child.classList.contains("modal-backdrop"))
            .at(-1).children[0];
        assert.ok(dialog.classList.contains("template-editor-modal"));
        assert.match(dialog.textContent, /New Template/);

        const nameInput = dialog.querySelector(".template-name-input");
        const categoryInput = dialog.querySelector(".template-category-input");
        const descInput = dialog.querySelector(".template-desc-input");
        const contentInput = dialog.querySelector(".template-content-input");
        const modeSelect = dialog.querySelector(".template-mode-select");
        const effortSelect = dialog.querySelector(".template-effort-select");
        assert.equal(contentInput.value, "Audit auth middleware and write regression tests.");

        nameInput.value = "Auth Audit";
        categoryInput.value = "Security";
        descInput.value = "Review auth checks";
        modeSelect.value = "plan";
        effortSelect.value = "high";
        dialog.querySelector(".templates-form").dispatch("submit");
        assert.equal(backdrops().length, 1, "saving closes New Template modal and keeps Templates modal open");

        /* verify list, search filter, and load inside Templates modal */
        listModal = templatesDialog();
        assert.equal(listModal.querySelectorAll(".template-item").length, 1);
        assert.match(listModal.querySelector(".template-item").textContent, /Auth Audit/);
        assert.match(listModal.querySelector(".template-item").textContent, /Security/);

        const searchInput = listModal.querySelector(".templates-search");
        searchInput.value = "nomatch";
        searchInput.dispatch("input");
        assert.equal(listModal.querySelectorAll(".template-item").length, 0);
        searchInput.value = "Security";
        searchInput.dispatch("input");
        assert.equal(listModal.querySelectorAll(".template-item").length, 1);

        /* load into composer */
        task.value = "";
        listModal.querySelector(".template-load-btn").dispatch("click");
        assert.equal(task.value, "Audit auth middleware and write regression tests.");
        assert.equal(document.getElementById("approvalMode").value, "plan");
        assert.equal(document.getElementById("taskEffort").value, "high");
        assert.equal(backdrops().length, 0, "loading a template closes the Templates modal");

        /* edit opens separate Edit Template modal */
        templatesBtn.dispatch("click");
        listModal = templatesDialog();
        listModal.querySelector(".template-edit-btn").dispatch("click");
        assert.equal(backdrops().length, 2);
        const editDialog = [...document.body.children]
            .filter(child => child.classList.contains("modal-backdrop"))
            .at(-1).children[0];
        assert.ok(editDialog.classList.contains("template-editor-modal"));
        assert.match(editDialog.textContent, /Edit Template/);
        editDialog.querySelector(".template-content-input").value = "Updated audit prompt";
        editDialog.querySelector(".templates-form").dispatch("submit");
        assert.equal(backdrops().length, 1);

        /* verify updated preview in Templates modal & close via Escape / close button */
        assert.match(listModal.querySelector(".template-item-preview").textContent, /Updated audit prompt/);
        Modal.closeTop("test");
        assert.equal(backdrops().length, 0, "closing Templates modal removes backdrop");

        /* /templates <name> slash command loads template into #task without wiping it */
        task.value = "/templates Auth Audit";
        document.getElementById("taskForm").dispatch("submit");
        await new Promise(resolve => setTimeout(resolve, 10));
        assert.equal(task.value, "Updated audit prompt");

        /* reopen modal: Import and Export buttons exist inside Templates modal */
        templatesBtn.dispatch("click");
        listModal = templatesDialog();
        assert.ok(listModal, "reopening Templates modal to test import and export");
        assert.ok(listModal.querySelector(".template-import-btn"), "Import button in Templates modal");
        assert.ok(listModal.querySelector(".template-export-btn"), "Export button in Templates modal");
        assert.ok(listModal.querySelector(".template-import-input"), "hidden file input in Templates modal");

        /* test export */
        listModal.querySelector(".template-export-btn").dispatch("click");
        const msg = listModal.querySelector(".templates-modal-msg");
        assert.ok(!msg.hidden, "Export shows status message");
        assert.match(msg.textContent, /Exported/);

        /* test import file input */
        const fileInput = listModal.querySelector(".template-import-input");
        const mockFile = {
            name: "import.json",
            text: async () => JSON.stringify([
                { name: "Security Sweep", content: "Run security scanners.", category: "Security" }
            ])
        };
        Object.defineProperty(fileInput, "files", { value: [mockFile], configurable: true });
        fileInput.dispatch("change");
        await new Promise(resolve => setTimeout(resolve, 30));
        assert.match(listModal.textContent, /Security Sweep/);

        /* duplicate import prompts for overwrite vs skip */
        const dupFile = {
            name: "dup.json",
            text: async () => JSON.stringify([
                { name: "Security Sweep", content: "Run deep security scanners.", category: "Security" }
            ])
        };
        Object.defineProperty(fileInput, "files", { value: [dupFile], configurable: true });
        fileInput.dispatch("change");
        await new Promise(resolve => setTimeout(resolve, 30));
        const conflictPrompt = listModal.querySelector(".templates-import-conflict");
        assert.ok(conflictPrompt && !conflictPrompt.hidden, "duplicate import opens conflict prompt");
        listModal.querySelector(".template-import-skip-btn").dispatch("click");
        assert.equal(
            listModal.querySelector(".template-item-preview").textContent.includes("Run deep security scanners."),
            false,
            "skip preserves existing template content"
        );

        Object.defineProperty(fileInput, "files", { value: [dupFile], configurable: true });
        fileInput.dispatch("change");
        await new Promise(resolve => setTimeout(resolve, 30));
        listModal.querySelector(".template-import-overwrite-btn").dispatch("click");
        assert.match(listModal.textContent, /Run deep security scanners\./, "overwrite updates existing template content");

        /* search filter resets when Templates modal closes */
        const filterEl = listModal.querySelector(".templates-search");
        filterEl.value = "nomatch";
        filterEl.dispatch("input");
        assert.equal(listModal.querySelectorAll(".template-item").length, 0);
        Modal.closeTop("test");
        assert.equal(backdrops().length, 0);
        templatesBtn.dispatch("click");
        listModal = templatesDialog();
        assert.equal(listModal.querySelector(".templates-search").value, "", "search resets on close");
        assert.equal(listModal.querySelectorAll(".template-item").length, 2, "all templates visible after reopen");

        /* delete confirmation inside Templates modal: Cancel keeps item, Confirm deletes it */
        const beforeCount = listModal.querySelectorAll(".template-item").length;
        listModal.querySelector(".template-delete-btn").dispatch("click");
        assert.ok(listModal.querySelector(".template-confirm-delete-btn"), "confirm delete button appears");
        listModal.querySelector(".template-cancel-delete-btn").dispatch("click");
        assert.equal(listModal.querySelectorAll(".template-item").length, beforeCount, "Cancel preserves template");

        while (listModal.querySelector(".template-delete-btn")) {
            listModal.querySelector(".template-delete-btn").dispatch("click");
            listModal.querySelector(".template-confirm-delete-btn").dispatch("click");
        }
        assert.equal(listModal.querySelectorAll(".template-item").length, 0);
        assert.equal(backdrops().length, 1, "deleting templates keeps the Templates modal open");
        assert.match(listModal.querySelector(".templates-empty").textContent, /Samples/, "the empty list points at the samples");

        /* the Samples button adds the starter set, once */
        const samplesBtn = listModal.querySelector(".templates-modal-actions .template-samples-btn");
        assert.ok(samplesBtn, "Samples button sits with Import and Export");
        samplesBtn.dispatch("click");
        const sampleCount = listModal.querySelectorAll(".template-item").length;
        assert.ok(sampleCount >= 5, `samples are listed (${sampleCount})`);
        assert.match(listModal.querySelector(".templates-modal-msg").textContent, new RegExp(`Added ${sampleCount} sample templates`));
        assert.match(listModal.textContent, /Fix failing tests/);
        assert.match(listModal.textContent, /Security audit/);
        samplesBtn.dispatch("click");
        assert.equal(listModal.querySelectorAll(".template-item").length, sampleCount, "a second click adds nothing");
        assert.match(listModal.querySelector(".templates-modal-msg").textContent, /already here/);

        const reviewSample = listModal.querySelector(".templates-search");
        reviewSample.value = "Review changes";
        reviewSample.dispatch("input");
        task.value = "";
        listModal.querySelector(".template-load-btn").dispatch("click");
        assert.match(task.value, /Review the uncommitted changes/);
        assert.equal(document.getElementById("approvalMode").value, "plan", "a sample sets its mode");
        assert.equal(document.getElementById("taskEffort").value, "high", "a sample sets its effort");

        templatesBtn.dispatch("click");
        listModal = templatesDialog();
        while (listModal.querySelector(".template-delete-btn")) {
            listModal.querySelector(".template-delete-btn").dispatch("click");
            listModal.querySelector(".template-confirm-delete-btn").dispatch("click");
        }
        Modal.closeTop("test");
        assert.equal(backdrops().length, 0);

        /* LLM settings modal has Reload and Close footer buttons */
        const llmBtn = document.getElementById("llmSettingsButton");
        if (llmBtn) {
            llmBtn.dispatch("click");
            await new Promise(resolve => setTimeout(resolve, 10));
            const llmDialog = backdrops().at(-1);
            const footerLabels = [...llmDialog.querySelectorAll(".modal-foot button")].map(b => b.textContent.trim());
            assert.deepEqual(footerLabels, ["Reload", "Close"]);
            Modal.closeTop("test");
        }

        const modeEl = document.getElementById("approvalMode");
        modeEl.value = "auto";
        modeEl.dispatch("change");
        const effortEl = document.getElementById("taskEffort");
        effortEl.value = "inherit";
        effortEl.dispatch("change");
        task.value = "";
        task.dispatch("input");
    });

    await test("history groups conversations by project and workspace and supports filtering", async () => {

        console_.reply("/api/projects", {
            projects: [
                { id: "prj-api", name: "API Service", rootPath: "/repos/api-service" }
            ]
        });
        console_.reply("/api/sessions", {
            current: "s-api-1",
            sessions: [
                {
                    id: "s-api-1",
                    title: "Fix auth endpoint",
                    project_id: "prj-api",
                    project_name: "API Service",
                    workspace: "/repos/api-service",
                    turns: 2,
                    events: 4,
                    updated_at: "2026-11-27T10:00:00.000Z"
                },
                {
                    id: "s-ws-a",
                    title: "Default repo cleanup",
                    project_id: null,
                    workspace: "/workspace/main",
                    turns: 1,
                    events: 2,
                    updated_at: "2026-11-26T10:00:00.000Z"
                },
                {
                    id: "s-ws-b",
                    title: "Standalone scripts audit",
                    project_id: null,
                    workspace: "/repos/scripts",
                    turns: 3,
                    events: 6,
                    updated_at: "2026-11-25T10:00:00.000Z"
                }
            ]
        });

        document.getElementById("historyButton").dispatch("click");
        try {
            await new Promise(resolve => setTimeout(resolve, 15));

            const dialog = backdrops().at(-1).children[0];
            const groups = [...dialog.querySelectorAll(".history-group")];
            assert.equal(groups.length, 3, "renders separate groups for the project and each distinct workspace");
            assert.equal(dialog.querySelector(".history-group-kind"), null, "no Project/Workspace chip: everything is a project");
            assert.doesNotMatch(dialog.querySelector(".history-search").getAttribute("placeholder"), /workspace/i);
            assert.match(groups[0].textContent, /API Service/);
            assert.match(groups[0].textContent, /Fix auth endpoint/);

            const scopeFilter = dialog.querySelector(".history-scope-filter");
            assert.ok(scopeFilter, "renders project/workspace filter dropdown when multiple groups exist");
            scopeFilter.value = "workspace:/repos/scripts";
            scopeFilter.dispatch("change");
            assert.equal(dialog.querySelectorAll(".history-group").length, 1);
            assert.match(dialog.querySelector(".history-group").textContent, /Standalone scripts audit/);

            scopeFilter.value = "all";
            scopeFilter.dispatch("change");
            assert.equal(dialog.querySelectorAll(".history-group").length, 3);

            const search = dialog.querySelector(".history-search");
            search.value = "auth endpoint";
            search.dispatch("input");
            assert.equal(dialog.querySelectorAll(".session-row").length, 1);
        } finally {
            Modal.closeTop("test");
        }
    });
};
