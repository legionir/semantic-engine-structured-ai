/*
|--------------------------------------------------------------------------
| Home page: the dashboard above the widgets (mockup: dark-home)
|--------------------------------------------------------------------------
|
| What the mockup's Home screen adds around the widgets: a greeting, the
| server's state as chips (/api/health), four quick actions, and the
| Continue card for the conversation worth going back to (/api/conversations,
| with the plan's step progress the server now reports).
|--------------------------------------------------------------------------
*/

import { render } from "../vendor/preact.module.js";
import { icon } from "../ui/icon.js";
import { iconVNode } from "../ui/icon.js";
import { api, html } from "./api.js";

const state = {
    health: null,
    conversations: [],
    loaded: false
};

let container = null;
/* home.js hands in its tab switch, so Quick chat needs no page load */
let showTab = null;


export function greeting(now = new Date()) {

    const hour = now.getHours();

    if (hour < 5) return { hello: "Good night.", ask: "What should we build?" };
    if (hour < 12) return { hello: "Good morning.", ask: "What should we build?" };
    if (hour < 18) return { hello: "Good afternoon.", ask: "What should we work on?" };

    return { hello: "Good evening.", ask: "What should we build?" };
}


/* "2 min ago", "1 h ago", "yesterday" — the mockup's card and rows */
export function ago(at, now = Date.now()) {

    const ms = typeof at === "number" ? at : Date.parse(at);

    if (Number.isNaN(ms)) return "";

    const seconds = Math.max(0, Math.round((now - ms) / 1000));

    if (seconds < 60) return "just now";
    if (seconds < 3600) return `${Math.round(seconds / 60)} min ago`;
    if (seconds < 86400) return `${Math.round(seconds / 3600)} h ago`;
    if (seconds < 172800) return "yesterday";

    return `${Math.round(seconds / 86400)} d ago`;
}


function StatusChips() {

    const health = state.health;

    if (!health) return null;

    const runs = health.gateway?.active_runs;
    const sandbox = health.sandbox;

    return html`
        <div class="home-chips" role="list" aria-label="Server state">
            <span class="home-chip" role="listitem">
                <span class=${`home-dot ${health.status === "ok" ? "ok" : "bad"}`} aria-hidden="true"></span>
                ${health.status === "ok" ? "Server healthy" : "Server degraded"}
            </span>
            ${sandbox?.mode && html`
                <span class="home-chip" role="listitem" title=${`Sandbox: ${sandbox.mode}${sandbox.network ? ` · network ${sandbox.network}` : ""}`}>
                    Sandbox ${sandbox.mode}
                </span>`}
            ${Number.isFinite(runs) && runs > 0 && html`
                <span class="home-chip" role="listitem">${runs} run${runs === 1 ? "" : "s"}</span>`}
        </div>`;
}


/* a plain click switches tab in place; a modified one (new tab) follows the href */
function quickChat(event) {

    if (!showTab || event.defaultPrevented || event.button > 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;

    event.preventDefault();
    showTab("chat");
}


/* each action opens the console at what it names (app/deep-link.js) */
function QuickActions() {

    return html`
        <div class="home-actions">
            <a class="home-action primary" href="/console?open=new-task">
                ${iconVNode("spark")}
                <span>New task</span>
            </a>
            <a class="home-action" href="/?tab=chat" onClick=${quickChat}>
                ${iconVNode("chat")}
                <span>Quick chat</span>
            </a>
            <a class="home-action" href="/console?open=new-project">
                ${iconVNode("plus")}
                <span>New project</span>
            </a>
            <a class="home-action" href="/console?open=terminal">
                ${iconVNode("terminal")}
                <span>Terminal</span>
            </a>
        </div>`;
}


/* the conversation worth going back to: an approval first, then a run
   still going, then the most recent thing that ever started */
function pickContinue() {

    const started = state.conversations.filter(item => item.started_at);

    if (started.length === 0) return null;

    const waiting = started.find(item => (item.pending_approvals || 0) > 0);
    const running = started.find(item => item.status === "running");

    return waiting || running
        || [...started].sort((a, b) => String(b.started_at).localeCompare(String(a.started_at)))[0];
}


function ContinueCard() {

    const item = pickContinue();

    if (!item) return null;

    const plan = item.plan;
    const percent = plan && plan.total > 0
        ? Math.min(100, Math.round((plan.done / plan.total) * 100))
        : null;
    const href = item.project_id
        ? `/console?project=${encodeURIComponent(item.project_id)}`
        : "/console";

    return html`
        <section class="home-continue" aria-labelledby="homeContinueTitle">
            <h2 id="homeContinueTitle" class="home-eyebrow">Continue</h2>
            <a class="home-continue-card" href=${href}>
                <span class="home-continue-title">${item.task || "Untitled task"}</span>
                <span class="home-continue-meta">
                    ${plan ? `step ${Math.min(plan.done + 1, plan.total)} of ${plan.total}` : item.status}
                    ${" · "}
                    ${ago(item.finished_at || item.started_at)}
                </span>
                ${percent !== null && html`
                    <span class="home-progress" role="progressbar" aria-valuenow=${percent}
                        aria-valuemin="0" aria-valuemax="100" aria-label="Plan progress">
                        <span class="home-progress-fill" style=${`width: ${percent}%`}></span>
                    </span>`}
            </a>
        </section>`;
}


function Dashboard() {

    return html`
        <header class="home-greeting">
            <p class="home-greeting-hello">${greeting().hello}</p>
            <p class="home-greeting-ask">${greeting().ask}</p>
        </header>
        <${StatusChips} />
        <${QuickActions} />
        <${ContinueCard} />
        ${!state.loaded && html`<p class="home-muted">Loading…</p>`}`;
}


function draw() {

    if (container) render(html`<${Dashboard} />`, container);
}


export async function mountDashboard(element, { onShowTab = null } = {}) {

    container = element;
    showTab = onShowTab;
    draw();

    const [health, conversations] = await Promise.allSettled([
        api("/api/health"),
        api("/api/conversations")
    ]);

    if (health.status === "fulfilled") state.health = health.value;
    if (conversations.status === "fulfilled") {
        state.conversations = Array.isArray(conversations.value.conversations)
            ? conversations.value.conversations
            : [];
    }

    state.loaded = true;
    draw();
}
