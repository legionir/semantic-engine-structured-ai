/*
| Conversation view: message bubbles, the per-response execution blocks,
| and the "thinking" bubble while a request is in flight.
|
| An execution block is a timeline of the tool calls and delegations: a
| mark per step (running, done, failed), the tool or "delegate" with the
| sub-agent, what it worked on (a path, a command, a task) and how long it
| took, folded under "N tool calls · done · failed · time". A step that
| only answered has no block. Under a turn's answer sit its actions: Copy, the files
| the task changed (+added −removed, opens Changes on that task) and
| Review. Under a message the operator sent: Edit and Delete, which take
| the conversation back to just before it (message-actions.js).
|
| An agent's bubble is labelled with the model that wrote it (a sub-agent's
| name follows) and the tokens it used, small: "12.4k in · 380 out"
| ("~" when estimated). A step's tokens sit on its execution block,
| or on its reasoning when it had no block; a turn's answer shows the
| whole turn's. The tooltip has the exact numbers. A reasoning block shows
| a few lines with More / Less (thinking-clamp.js). Only the newest reasoning block is open: when another one
| arrives the earlier ones fold. An execution block is open while one of
| its calls runs and folds when they have all finished, unless the
| operator opened or closed it themselves.
|
| Items are keyed by position (the conversation only grows or is replaced
| wholesale) and execution blocks by their execution key, so an update
| never recreates a bubble: a reasoning block the operator opened again
| stays open, a selection survives, and an execution block keeps its state.
*/

import { html, memo } from "./dom.js";
import { clock, eventLabel, tokensText, tokensTitle, WHO } from "./formatters.js";
import { partialAnswer, streamingCall } from "./stream-preview.js";
import { Markdown } from "./markdown.js";
import { Walkthrough } from "./walkthrough-view.js";
import { ThinkingClamp } from "./thinking-clamp.js";
import { conversationItems, executionSteps, indexTurnEvents, messageExecutionKey, modelsOf, stepsSummary, turnChanges, usageIndex } from "./conversation-model.js";


function Stamp({ at }) {

    return at ? html`<span class="stamp">${clock(at)}</span>` : null;
}


function AgentBody({ content, rawMode, className = "message-content" }) {

    if (rawMode) {
        return html`<pre class=${`raw-message-content ${className}`.trim()}>${content}</pre>`;
    }

    return html`<${Markdown} class=${className} text=${content} />`;
}


/* Edit and Delete under a sent message; none while a task runs */
function SentActions({ message, onEdit, onDelete }) {

    return html`<span class="message-actions">
        <button type="button" class="message-action message-edit" title="Edit this message and regenerate the answer" aria-label="Edit message" onClick=${() => onEdit(message)}></button>
        <button type="button" class="message-action message-delete" title="Delete this message and everything after it" aria-label="Delete message" onClick=${() => onDelete(message)}></button>
    </span>`;
}


/* who wrote an agent's message: the model, the agent, its role and the layer */
export function authorOf(message, model) {

    const name = model || WHO.assistant;
    const parts = [name];

    if (message.agent) parts.push(message.agent);
    if (message.persona) parts.push(message.persona);
    if (Number.isFinite(message.depth)) parts.push(`layer ${message.depth}`);

    return parts.join(" · ");
}


/* how many bubbles were drawn: the U3 performance test reads it */
export const renderCounts = { bubbles: 0 };


export function Bubble({ message, rawMode = false, stamp = true, model = null, open = true, tokens = "", tokensHint = "" }) {

    renderCounts.bubbles++;
    const kind = message.kind || "message";
    const content = String(message.content || "");
    const className = `bubble ${message.role} ${kind === "message" ? "" : kind}`.trim();
    const showRaw = Boolean(rawMode && message.role === "assistant");

    if (kind === "thinking") {

        /* the newest is open; earlier ones fold when it arrives. The title
           sits above the dashed box, with the time it was written. */
        return html`<div class=${className}>
            <details open=${open}>
                <summary title=${tokensHint || undefined}>${["Thinking", message.at ? clock(message.at) : null, authorOf(message, model),
                    message.iteration ? `iteration ${message.iteration}` : null, tokens || null].filter(Boolean).join(" · ")}</summary>
                <div class="thinking-box">
                    <${ThinkingClamp} text=${content}>
                        <${AgentBody} content=${content} rawMode=${showRaw} className="thinking-content message-content" />
                    <//>
                </div>
            </details>
        </div>`;
    }

    if (kind === "model") {

        return html`<div class=${className}>
            <span class="who">${`${authorOf(message, model)} · response${
                message.iteration ? ` · iteration ${message.iteration}` : ""}`}</span>
            <${AgentBody} content=${content} rawMode=${showRaw} />
            ${message.truncated ? html`<span class="truncated">response preview truncated</span>` : null}
            <${Stamp} at=${message.at} />
        </div>`;
    }

    if (kind === "git-report") {

        return html`<div class=${className}>
            <span class="who">${`git${message.branch ? ` · ${message.branch}` : ""}`}</span>
            <${AgentBody} content=${content} rawMode=${showRaw} />
            ${message.walkthrough ? html`<${Walkthrough} walk=${message.walkthrough} summary=${message.checks || ""} />` : null}
            <${Stamp} at=${message.at} />
        </div>`;
    }

    return html`<div class=${className}>
        <span class="who" title=${tokensHint || undefined}>${`${message.role === "assistant" ? authorOf(message, model) : kind === "schedule" ? "scheduled job" : WHO[message.role] || message.role}${kind === "error" ? " · failed" : ""}${tokens ? ` · ${tokens}` : ""}`}</span>
        <${AgentBody} content=${content} rawMode=${showRaw} />
        ${stamp ? html`<${Stamp} at=${message.at} />` : null}
    </div>`;
}


/* the operator's message: its time and Edit / Delete sit small under the bubble */
function SentMessage({ message, rawMode, actions }) {

    return html`<div class="sent">
        <${Bubble} message=${message} rawMode=${rawMode} stamp=${false} />
        <div class="sent-foot">
            <${Stamp} at=${message.at} />
            ${actions}
        </div>
    </div>`;
}


const STEP_MARK = { running: "", done: "✓", failed: "✕", retry: "↻" };


function seconds(ms) {

    if (!Number.isFinite(ms)) return "";

    return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(ms < 10000 ? 1 : 0)} s`;
}


function Step({ step, open }) {

    const Body = open ? "button" : "span";

    return html`<li class=${`step ${step.status}`}>
        <span class="step-mark" aria-label=${step.status}>${STEP_MARK[step.status] ?? ""}</span>
        <${Body}
            class=${`step-body${open ? " step-open" : ""}`}
            type=${open ? "button" : undefined}
            title=${open ? "The full call: arguments and result" : undefined}
            onClick=${open || undefined}
        >
            <span class="step-head">
                <span class="tool-chip">${step.name}</span>
                ${step.agent && step.agent !== "main_agent" ? html`<span class="step-agent">${step.agent}</span>` : null}
                ${step.exitCode ? html`<span class="step-exit">exit ${step.exitCode}</span>` : null}
            </span>
            ${step.kind === "interim"
                ? html`<span class="step-interim">${step.text}</span>`
                : step.detail ? html`<span class="step-detail" title=${step.detail}>${step.detail}</span>` : null}
            ${step.error ? html`<span class="step-error">${step.error}</span>` : null}
        </${Body}>
        <span class="step-time">${step.status === "running" ? "…" : seconds(step.duration)}</span>
    </li>`;
}


/* open while a call runs, folded once all have finished; the operator's own choice wins */
export function executionOpen(summary, opened, closed) {

    return !closed && (summary.running > 0 || opened);
}


function ExecutionBlock({ executionKey, events, opened, closed, onToggle, openCall, tokens = "", tokensHint = "" }) {

    const turnId = executionKey.split("|")[0];
    const steps = executionSteps(events);
    const summary = stepsSummary(steps);
    const open = executionOpen(summary, opened, closed);
    const phases = events
        .filter(event => event.type === "agent:iteration" || event.type === "agent:action")
        .map(eventLabel);

    return html`<details
        class=${`turn-execution${summary.failed ? " has-failures" : ""}${summary.running ? " is-running" : ""}`}
        data-execution-key=${executionKey}
        data-turn-id=${turnId || undefined}
        open=${open}
        onToggle=${event => {
            /* a fold the view made itself is not the operator's choice */
            if (event.currentTarget.open !== open) onToggle(executionKey, event.currentTarget.open);
        }}
    >
        <summary>
            <span class="turn-execution-title">execution</span>
            <span class="turn-execution-count">${summary.text}</span>
            ${tokens ? html`<span class="turn-execution-tokens" title=${tokensHint}>${tokens}</span>` : null}
        </summary>
        <div class="turn-execution-body">
            ${phases.length ? html`<div class="turn-execution-phases">${phases.join(" · ")}</div>` : null}
            <ol class="steps">
                ${steps.map((step, index) => html`<${Step} key=${step.id || index} step=${step} open=${openCall(step.callKey)} />`)}
            </ol>
        </div>
    </details>`;
}


/* Copy, what the task changed, and Review, under a turn's answer */
function TurnActions({ message, changes, onOpenChanges, onReview }) {

    const copy = event => {
        const button = event.currentTarget;
        navigator.clipboard?.writeText(String(message.content || "")).then(
            () => {
                button.classList.add("copied");
                setTimeout(() => button.classList.remove("copied"), 1400);
            },
            () => {}
        );
    };

    return html`<div class="turn-actions">
        <button type="button" class="turn-action turn-copy" onClick=${copy}>Copy</button>
        ${changes && changes.files > 0 ? html`<button
            type="button"
            class="turn-action turn-changes"
            title="Review what this task changed, file by file"
            onClick=${() => onOpenChanges?.(changes.run_id)}
        >
            ${`${changes.files} ${changes.files === 1 ? "file" : "files"} changed`}
            <span class="plus">+${changes.added || 0}</span>
            <span class="minus">−${changes.removed || 0}</span>
        </button>` : null}
        ${changes && changes.files > 0 ? html`<button
            type="button"
            class="turn-action turn-review"
            title="A structured review of the uncommitted changes"
            onClick=${() => onReview?.()}
        >Review</button>` : null}
    </div>`;
}


/* the agent's final answer of a turn (not its reasoning or an error) */
function isAnswer(message) {

    return message.role === "assistant" && message.kind === "response" && Boolean(message.turn_id);
}


export function waitingText(waiting, now = Date.now()) {

    if (!waiting) return "";

    /* the counter runs from the first streamed text; a waiting request
       that has said nothing yet has no seconds to show */
    if (waiting.rate_limited) return "Waiting for a provider request slot";
    if (!waiting.countSince) return "";
    return `${(Math.max(0, now - waiting.countSince) / 1000).toFixed(1)} s`;
}


function PendingBubble({ waiting }) {

    /* a tool call being written is one line, tool → path; only fs_write shows its content */
    const call = waiting.structured ? streamingCall(waiting.text) : null;
    const answer = call && call.tool !== "fs_write" ? "" : partialAnswer(waiting.text, waiting.structured);
    const live = answer || String(waiting.reasoning || "").trim();
    /* writing a tool call shows no text, but it is still writing */
    const writing = Boolean(answer || String(waiting.text || "").trim());
    const target = call?.tool ? `${call.tool}${call.path ? ` → ${call.path}` : ""}` : "";

    /* from the request's start the card is on screen with its title —
       it is never removed, and its three slots (seconds, call line, the
       writing window) are always laid out, so the card's width and
       height do not change across waiting, writing and finished: only
       the slot contents change as the stream arrives */
    const who = waiting.model || waiting.agent;
    const title = waiting.rate_limited
        ? `${who} · queued for provider rate limit`
        : writing ? `${who} · writing` : ["Thinking", waiting.since ? clock(waiting.since) : null, who].filter(Boolean).join(" · ");
    const streaming = Boolean(waiting.countSince || live || target);

    return html`<div class="bubble assistant pending" key="pending">
        <span class="who">${title}</span>
        <div class=${`pending-box${streaming ? " is-live" : ""}`}>
            <span class="text">${waitingText(waiting)}</span>
            <span class="call" title=${target || null}>${target}</span>
            <div class=${`partial${answer ? "" : " reasoning"}`}><span>${live.slice(-1500)}</span></div>
        </div>
    </div>`;
}


/*
| Plan U3: a bubble, an answer or an execution block is drawn again only
| when what it shows changed. Messages are appended, not edited, so the
| message object (and its content) is what a bubble shows; an execution
| block's events only grow, so their count and newest event name it.
*/
const sameMessage = (a, b) => a.message === b.message && a.message.content === b.message.content &&
    a.rawMode === b.rawMode && a.model === b.model && a.open === b.open && a.tokens === b.tokens;

const sameChanges = (a, b) => a === b || Boolean(a && b && a.run_id === b.run_id &&
    a.files === b.files && a.added === b.added && a.removed === b.removed);

const MemoBubble = memo(Bubble, sameMessage);

const MemoSent = memo(SentMessage, (a, b) => sameMessage(a, b) && a.rewindable === b.rewindable);

const MemoAnswer = memo(
    ({ message, rawMode, model, changes, onOpenChanges, onReview, tokens, tokensHint }) => html`<div class="answer">
        <${Bubble} message=${message} rawMode=${rawMode} model=${model} tokens=${tokens} tokensHint=${tokensHint} />
        <${TurnActions} message=${message} changes=${changes} onOpenChanges=${onOpenChanges} onReview=${onReview} />
    </div>`,
    (a, b) => sameMessage(a, b) && sameChanges(a.changes, b.changes)
);

const MemoExecution = memo(
    ExecutionBlock,
    (a, b) => a.executionKey === b.executionKey && a.opened === b.opened && a.closed === b.closed &&
        a.events.length === b.events.length && a.events.at(-1) === b.events.at(-1) &&
        a.events[0] === b.events[0] && a.calls === b.calls && a.callCount === b.callCount && a.tokens === b.tokens
);


export function Chat({ state, onToggleExecution, onOpenChanges, onReview, onOpenCall, onEditMessage, onDeleteMessage, canRewind }) {

    const pending = state.waiting ? html`<${PendingBubble} key="pending" waiting=${state.waiting} />` : null;

    if (state.messages.length === 0) {
        return state.projectLoading
            ? html`<p class="empty loading" key="empty">Loading the conversation…</p>`
            : html`<p class="empty" key="empty">No messages yet. Describe a task to start.</p>${pending}`;
    }

    const items = conversationItems(state.messages, indexTurnEvents(state.events));
    const rawMode = Boolean(state.chatRawMode);
    const changesOf = turnChanges(state.events);
    const modelOf = modelsOf(state.messages);
    const lastThinking = items.findLastIndex(item => item.type === "message" && item.message.kind === "thinking");
    /* a step's tokens go on its execution block, else on its reasoning; an answer shows its turn's */
    const usage = usageIndex(state.messages);
    const blocks = new Set(items.filter(item => item.type === "execution").map(item => item.key));
    const stepTokens = key => (key && !blocks.has(key) ? usage.ofKey(key) : null);
    /* only a call this page still holds can be opened in full */
    const openCall = key => (key && onOpenCall && state.calls?.has(key) ? () => onOpenCall(key) : null);
    const rewindable = message => Boolean(canRewind && onEditMessage && canRewind(message));
    const sentActions = message => html`<${SentActions} message=${message} onEdit=${onEditMessage} onDelete=${onDeleteMessage} />`;

    return html`${items.map((item, index) => item.type === "execution"
        ? html`<${MemoExecution}
            key=${`x${item.key}`}
            executionKey=${item.key}
            events=${item.events}
            opened=${state.openExecutionKeys.has(item.key)}
            closed=${state.closedExecutionKeys.has(item.key)}
            onToggle=${onToggleExecution}
            openCall=${openCall}
            calls=${state.calls}
            callCount=${state.calls?.size ?? 0}
            tokens=${tokensText(usage.ofKey(item.key))}
            tokensHint=${tokensTitle(usage.ofKey(item.key), "this step")}
        />`
        : isAnswer(item.message)
            ? html`<${MemoAnswer}
                key=${item.key}
                message=${item.message}
                rawMode=${rawMode}
                model=${modelOf(item.message)}
                changes=${changesOf(item.message.turn_id)}
                tokens=${tokensText(usage.ofTurn(item.message.turn_id))}
                tokensHint=${tokensTitle(usage.ofTurn(item.message.turn_id), "this turn")}
                onOpenChanges=${onOpenChanges}
                onReview=${onReview}
            />`
            : item.message.role === "user"
                ? html`<${MemoSent} key=${item.key} message=${item.message} rawMode=${rawMode} rewindable=${rewindable(item.message)} actions=${rewindable(item.message) ? sentActions(item.message) : null} />`
                : html`<${MemoBubble}
                    key=${item.key}
                    message=${item.message}
                    rawMode=${rawMode}
                    model=${modelOf(item.message)}
                    open=${index === lastThinking}
                    tokens=${item.message.kind === "thinking" ? tokensText(stepTokens(messageExecutionKey(item.message))) : ""}
                    tokensHint=${item.message.kind === "thinking" ? tokensTitle(stepTokens(messageExecutionKey(item.message)), "this step") : ""}
                />`)}${pending}`;
}
