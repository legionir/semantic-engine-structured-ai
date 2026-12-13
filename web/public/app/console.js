/*
|--------------------------------------------------------------------------
| Console controller
|--------------------------------------------------------------------------
|
| The entry the page loads (through main.js). The console keeps no state of
| its own beyond what the runtime reports: events from the stream go
| through the reducer in runtime-state.js into the store (store.js), and
| the panels are views mounted on store regions that redraw themselves.
| The request/response flows live in one controller per feature
| (*-controller.js, project-*.js); this file wires index.html's controls
| to them and starts the console.
|
| Three things are deliberately modal rather than inline, because they
| interrupt: settings, an approval request, and the full detail of one
| executed call. They share the Modal service in modal.js.
*/

import { prefersReducedMotion } from "../ui/motion.js";
import { openSystem, refreshSystemWarnings } from "./system-view.js";
import { openProcesses } from "./processes-controller.js";
import { openSchedules } from "./schedules-controller.js";
import { initInterrupted } from "./interrupted-controller.js";
import { initUpdateBanner } from "./update-view.js";
import { initQuality } from "./quality-controller.js";
import { state, touch } from "./store.js";
import { mount } from "./dom.js";
import { Attachments } from "./composer-view.js";
import { approvals, el, failureText, notifyError, pushMessage } from "./console-core.js";
import { openHistory } from "./history-controller.js";
import { openMcp } from "./mcp-controller.js";
import { openDiscussion } from "./discussion-controller.js";
import { mountViews, openEventsModal, openExecutionModal, openPlanModal, toggleChatRawMode } from "./panels-controller.js";
import { changeApprovalMode, changeAutoContinue, loadSettings, openLlmSettings, openSettings } from "./settings-controller.js";
import { apiFetch } from "./auth-transport.js";
import { connect } from "./stream-controller.js";
import { initTaskDraft, removeAttachment, selectedReasoningEffort, submitCorrection, submitTask, writeTaskDraft } from "./composer-controller.js";
import { initConversations } from "./conversations-controller.js";
import { messageQueueActions, stopProjectQueue } from "./queue-controller.js";
import { QueuePanel } from "./queue-view.js";
import { mountDashboard, primeProjectFromRoute } from "./projects-controller.js";
import { initProjects } from "./project-manager.js";
import { installPanelErrorReporting, openLogs, startLogBadge } from "./logs-controller.js";
import { openTerminal } from "./terminal-controller.js";
import { applyDeepLink } from "./deep-link.js";
import { openFiles } from "./files-controller.js";
import { initLogout } from "./logout-controller.js";
import { initMentions } from "./mention-controller.js";
import { initCommandPalette, openCommandPalette } from "./palette-controller.js";
import { loadPromptCommands, runPromptCommand } from "./mcp-commands.js";
import { executeSlashCommand, listCommands, registerCommand, registerCommandProvider } from "./slash-commands.js";
import { listTemplates } from "./task-templates.js";
import { seedSampleTemplates } from "./task-template-samples.js";
import { applyTemplateToComposer, closeTemplatesModal, loadTemplateByName, openTemplatesModal } from "./templates-controller.js";
import { openSkillsModal, skillSlashCommand } from "./skills-controller.js";
import { initMobileTabs } from "./mobile-tabs.js";
import { initOptionsSheet } from "./options-sheet.js";
import { installSegmentScroll } from "../ui/segment.js";
import { hugViewport } from "../ui/viewport.js";
import { notify, isNetworkError } from "../ui/notify.js";
import { lazy } from "./lazy.js";


/* views only a click opens: each loads on its first use (lazy.js) */
const openUsage = lazy(() => import("./usage-view.js"), "openUsage");
const openPreview = lazy(() => import("./preview-controller.js"), "openPreview");
const openNotifications = lazy(() => import("./notifications-view.js"), "openNotifications");
const openAgentsModal = lazy(() => import("./agents-controller.js"), "openAgentsModal");


function clearComposerInput() {

    const field = el("task");
    if (field) field.value = "";
    writeTaskDraft("");
    touch("composer");
}


async function submitComposerTask() {

    closeTemplatesModal();
    let task = el("task").value.trim();

    if (task === "" && state.attachments.length === 0) {
        return;
    }

    if (task.startsWith("/")) {
        const result = await executeSlashCommand(task, { source: "submit" });
        if (result.handled) {
            if (result.ok) {
                if (!result.value?.preserveInput) clearComposerInput();
            } else {
                notifyError(result.error);
            }
            return;
        }
    }

    if (task === "") {
        task = "Inspect the attached file(s) and determine the appropriate next step.";
    }

    await submitTask(task, selectedReasoningEffort());
}


async function cancelCurrentRun() {

    stopProjectQueue();
    state.stopPending = true;
    touch("run");

    /* the conversation on screen; the default view stops the run it shows */
    const projectId = state.currentProjectId || state.activeProjectId;
    const url = projectId
        ? `/api/projects/${encodeURIComponent(projectId)}/cancel`
        : "/api/cancel";

    try {
        const response = await apiFetch(url, { method: "POST" });
        if (!response.ok) throw new Error(`Stop request failed (${response.status}).`);
    } catch (error) {
        state.stopPending = false;
        touch("run");
        notify(error.message || "Stop request failed.", { retry: isNetworkError(error) ? cancelCurrentRun : null });
    }
}


el("taskForm").addEventListener("submit", async submitEvent => {

    submitEvent.preventDefault();
    await submitComposerTask();
});


/* ------------------------------------------------------------- controls */

/* Run and Queue submit the form; Stop cancels (panels-controller sets the mode) */
el("runButton").addEventListener("click", event => {

    if (event.currentTarget.dataset.mode === "sequence") {
        event.preventDefault();
        stopProjectQueue();
        notify("Remaining projects were stopped. Any task already submitted was not cancelled.");
        return;
    }
    if (event.currentTarget.dataset.mode === "stop") {
        event.preventDefault();
        void cancelCurrentRun();
    }
});


async function clearConversation() {

    try {
        /* a project's tab starts its own conversation afresh */
        const projectId = state.currentProjectId;
        const response = await apiFetch(
            projectId ? `/api/projects/${encodeURIComponent(projectId)}/clear` : "/api/clear",
            { method: "POST" }
        );
        if (!response.ok) {
            notify(await failureText(response, "The conversation was not cleared"));
            return;
        }
    } catch (error) {
        notify(`The conversation was not cleared: ${error.message || "network error"}`, { retry: clearConversation });
    }
}


el("clearButton").addEventListener("click", clearConversation);


el("autoContinue").addEventListener("change", event => changeAutoContinue(event.target.checked));
el("approvalMode").addEventListener("change", event => {
    const mode = event.target.value;
    if (mode === "plan") {
        state.composerPlanMode = true;
        touch("header");
        return;
    }
    state.composerPlanMode = false;
    touch("header");
    changeApprovalMode(mode);
});


el("settingsButton").addEventListener("click", openSettings);
el("llmSettingsButton").addEventListener("click", openLlmSettings);
el("planButton").addEventListener("click", openPlanModal);
initLogout(el("logoutButton"));

const closeMobileMenu = () => {
    const header = el("consoleHeader");
    if (!header?.classList.contains("menu-open")) return;
    header.classList.remove("menu-open");
    el("mobileMenuToggle")?.setAttribute("aria-expanded", "false");
};

el("mobileMenuToggle").addEventListener("click", () => {
    const header = el("consoleHeader");
    const open = header.classList.toggle("menu-open");
    el("mobileMenuToggle").setAttribute("aria-expanded", String(open));
});

/* desktop: the header's main views stand for the menu's own buttons */
el("headerPrimary")?.addEventListener("click", event => {
    const button = event.target.closest("[data-target]");
    if (!button) return;
    closeMobileMenu();
    el(button.dataset.target)?.click();
});

el("consoleMenu").addEventListener("click", event => {
    if (event.target.closest("button")) closeMobileMenu();
});

document.addEventListener("click", event => {
    /* the phone tab bar's More button opens this menu as a sheet */
    /* on phones the menu is in the More sheet (more-sheet.js), outside the header */
    if (!event.target.closest("#consoleHeader, #tabMore, .more-sheet")) closeMobileMenu();
});

document.addEventListener("keydown", event => {
    if (event.key === "Escape") closeMobileMenu();
});

/* phones: Options opens a bottom sheet (options-sheet.js) */
initOptionsSheet();

el("commandPaletteButton")?.addEventListener("click", openCommandPalette);
el("composerPaletteButton")?.addEventListener("click", openCommandPalette);
el("mcpButton").addEventListener("click", openMcp);
el("logsButton").addEventListener("click", openLogs);
el("usageButton").addEventListener("click", openUsage);
el("systemButton").addEventListener("click", openSystem);
el("terminalButton").addEventListener("click", openTerminal);
el("processesButton").addEventListener("click", () => openProcesses());
el("previewButton").addEventListener("click", () => openPreview());
el("schedulesButton").addEventListener("click", () => openSchedules());
el("filesButton").addEventListener("click", openFiles);
el("historyButton").addEventListener("click", openHistory);
el("executionButton").addEventListener("click", openExecutionModal);
el("eventsButton").addEventListener("click", openEventsModal);
el("discussionButton").addEventListener("click", openDiscussion);
el("approvalsButton").addEventListener("click", () => approvals.open());
el("notificationsButton").addEventListener("click", openNotifications);

/* Theme · System / Light / Dark (theme.js applies it before the page paints) */
function syncThemeButton() {
    const button = el("themeButton");
    const theme = typeof window !== "undefined" ? window.StructuredAiTheme : null;
    if (!button || !theme) return;
    const choice = theme.get();
    button.textContent = `Theme · ${choice.charAt(0).toUpperCase()}${choice.slice(1)}`;
    button.setAttribute("aria-label", `Theme: ${choice}. Click to switch`);
}
el("themeButton")?.addEventListener("click", () => {
    window.StructuredAiTheme?.cycle();
    syncThemeButton();
});
syncThemeButton();
el("correctButton").addEventListener("click", submitCorrection);
el("chatFormatToggle")?.addEventListener("click", toggleChatRawMode);
el("templatesButton")?.addEventListener("click", openTemplatesModal);
el("skillsButton")?.addEventListener("click", () => void openSkillsModal());
el("agentsButton")?.addEventListener("click", () => void openAgentsModal());


el("task").addEventListener("keydown", event => {

    if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
        el("taskForm").requestSubmit();
    }
});


function registerConsoleSlashCommands() {

    const builtins = [
        {
            name: "help",
            aliases: ["commands"],
            description: "List available slash commands",
            category: "General",
            execute: async () => {
                const items = await listCommands();
                const lines = items.map(cmd => `- \`${cmd.usage || `/${cmd.name}`}\` — ${cmd.description || cmd.category}`);
                pushMessage({ role: "assistant", kind: "message", content: `Available commands:\n${lines.join("\n")}`, at: Date.now() });
            }
        },
        { name: "palette", description: "Open searchable command palette", category: "Navigation", execute: () => openCommandPalette() },
        { name: "history", description: "Open saved conversations", category: "Navigation", execute: () => openHistory() },
        { name: "execution", description: "Open agent execution tree", category: "Navigation", execute: () => openExecutionModal() },
        { name: "events", description: "Open event stream log", category: "Navigation", execute: () => openEventsModal() },
        {
            name: "plan",
            description: "Open or focus the current plan",
            category: "Navigation",
            execute: () => {
                openPlanModal();
                if (!state.planModal) el("planPanel")?.scrollIntoView?.({ behavior: prefersReducedMotion() ? "auto" : "smooth", block: "nearest" });
            }
        },
        { name: "settings", description: "Open runtime settings", category: "Settings", execute: () => openSettings() },
        { name: "llm", aliases: ["model"], description: "Open LLM provider and model settings", category: "Settings", execute: () => openLlmSettings() },
        { name: "mcp", description: "Open MCP servers dialog", category: "Integration", execute: () => openMcp() },
        { name: "logs", description: "Open application logs", category: "System", execute: () => openLogs() },
        { name: "system", description: "Open system resource monitor", category: "System", execute: () => openSystem() },
        { name: "usage", aliases: ["tokens"], description: "Tokens of each model request, by model, agent and day", category: "System", execute: () => openUsage() },
        { name: "terminal", aliases: ["term", "sh"], description: "Open system terminal", category: "Tools", execute: () => openTerminal() },
        { name: "files", description: "Browse and edit project files", category: "Tools", execute: () => openFiles() },
        { name: "processes", aliases: ["ps"], description: "Watch, type into and kill the agent's background processes", category: "Tools", execute: () => openProcesses() },
        { name: "preview", aliases: ["open", "tunnel"], description: "Open an app running on this server (path, subdomain or tunnel) and test its API", category: "Tools", execute: () => openPreview() },
        { name: "discussion", description: "Open multi-agent discussion", category: "Actions", execute: () => openDiscussion() },
        { name: "changes", description: "Open the project's task changes", category: "Actions", execute: () => el("taskChangesButton")?.click() },
        { name: "review", description: "Open code review dialog", category: "Actions", execute: () => el("reviewButton")?.click() },
        { name: "projects", description: "Open project manager", category: "Projects", execute: () => el("projectsButton")?.click() },
        { name: "new-project", description: "Register or clone a new project", category: "Projects", execute: () => el("newProjectButton")?.click() },
        { name: "init", description: "Write AGENTS.md: instructions for agents working on this project", category: "Actions", execute: () => submitTask("/init", selectedReasoningEffort()) },
        { name: "clear", aliases: ["new"], description: "Start a new conversation", category: "Actions", execute: () => el("clearButton")?.click() },
        {
            name: "stop",
            aliases: ["cancel"],
            description: "Stop the running task",
            category: "Actions",
            execute: () => {
                if (state.status === "running") return cancelCurrentRun();
                pushMessage({ role: "assistant", kind: "message", content: "No task is currently running.", at: Date.now() });
            }
        },
        {
            name: "mode",
            aliases: ["approve"],
            description: "Switch approval or plan mode (auto, prompt, deny, plan)",
            usage: "/mode <auto|prompt|deny|plan>",
            category: "Settings",
            acceptsArgs: true,
            execute: args => {
                const select = el("approvalMode");
                const allowed = ["auto", "prompt", "deny", "plan"];
                const next = String(args || "").trim().toLowerCase();
                if (!next) {
                    pushMessage({ role: "assistant", kind: "message", content: `Current mode: \`${select?.value || "auto"}\`. Usage: \`/mode <auto|prompt|deny|plan>\``, at: Date.now() });
                    return;
                }
                if (!allowed.includes(next)) throw new Error(`Unknown mode "${next}". Choose one of: ${allowed.join(", ")}.`);
                if (select) {
                    select.value = next;
                    select.dispatchEvent(new Event("change", { bubbles: true }));
                }
                pushMessage({ role: "assistant", kind: "message", content: `Mode switched to \`${next}\`.`, at: Date.now() });
            }
        },
        {
            name: "effort",
            description: "Set reasoning effort (inherit, low, medium, high, xhigh)",
            usage: "/effort <inherit|low|medium|high|xhigh>",
            category: "Settings",
            acceptsArgs: true,
            execute: args => {
                const select = el("taskEffort");
                const allowed = ["inherit", "low", "medium", "high", "xhigh"];
                const next = String(args || "").trim().toLowerCase();
                if (!next) {
                    pushMessage({ role: "assistant", kind: "message", content: `Current effort: \`${select?.value || "inherit"}\`. Usage: \`/effort <inherit|low|medium|high|xhigh>\``, at: Date.now() });
                    return;
                }
                if (!allowed.includes(next)) throw new Error(`Unknown effort "${next}". Choose one of: ${allowed.join(", ")}.`);
                if (select) {
                    select.value = next;
                    select.dispatchEvent(new Event("change", { bubbles: true }));
                }
                pushMessage({ role: "assistant", kind: "message", content: `Reasoning effort set to \`${next}\`.`, at: Date.now() });
            }
        },
        {
            name: "raw",
            aliases: ["markdown"],
            description: "Toggle raw text vs rendered Markdown preview in chat",
            category: "Navigation",
            execute: () => {
                const raw = toggleChatRawMode();
                pushMessage({
                    role: "assistant",
                    kind: "message",
                    content: `Chat response view switched to ${raw ? "raw text" : "rendered Markdown"}.`,
                    at: Date.now()
                });
            }
        },
        {
            name: "templates",
            aliases: ["tpl", "template"],
            description: "Open task templates or load a saved template by name",
            usage: "/templates [name]",
            category: "Tools",
            acceptsArgs: true,
            execute: args => {
                const query = String(args || "").trim();
                if (!query) {
                    openTemplatesModal();
                    return;
                }
                const loaded = loadTemplateByName(query);
                if (!loaded) {
                    throw new Error(`No saved template matches "${query}". Run /templates to manage templates.`);
                }
                return { preserveInput: true };
            }
        }
    ];

    /* /skill <name> [message]: the skill's full text rides with the message */
    builtins.push(skillSlashCommand({ submit: task => submitTask(task, selectedReasoningEffort()) }));

    for (const command of builtins) registerCommand(command);

    registerCommandProvider(async () => {
        const prompts = await loadPromptCommands();
        return prompts.map(prompt => ({
            name: `${prompt.server}:${prompt.name}`,
            type: "prompt",
            server: prompt.server,
            prompt,
            description: prompt.description || "MCP prompt",
            category: "MCP",
            acceptsArgs: Boolean(prompt.arguments?.length),
            execute: () => runPromptCommand(prompt)
        }));
    });

    /* first visit only: a starter set of templates (see task-template-samples.js) */
    seedSampleTemplates();

    registerCommandProvider(() => listTemplates().map(template => ({
        name: `tpl:${template.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || template.id}`,
        description: template.description || `Load template "${template.name}"`,
        category: "Templates",
        execute: () => {
            applyTemplateToComposer(template);
            return { preserveInput: true };
        }
    })));
}


mountViews();

/* S2-6: keep the composer above the on-screen keyboard (guarded: static header markup) */
try {
    const convPanel = document.querySelector("#consoleMain .panel.conversation");
    if (convPanel) hugViewport(convPanel);
} catch { /* non-DOM test harness */ }

mountDashboard();

mount(el("attachmentList"), () => Attachments({ state, onRemove: removeAttachment }), ["attachments", "settings"]);

initTaskDraft();

registerConsoleSlashCommands();

initMentions();
initMobileTabs();

mount(el("messageQueue"), () => QueuePanel({ state, actions: messageQueueActions }), ["queue", "projects"]);

initConversations();

primeProjectFromRoute();

connect();

loadSettings();

initProjects();

startLogBadge();

initInterrupted();
initUpdateBanner({ openSystem });

initQuality();

refreshSystemWarnings();

installPanelErrorReporting();

installSegmentScroll();

initCommandPalette();

/* /console?open=… from the home page's quick actions (deep-link.js) */
applyDeepLink();
