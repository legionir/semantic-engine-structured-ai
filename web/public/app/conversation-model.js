/*
| Conversation helpers: message normalisation and the correlation between
| a model response and the tool events it caused. Pure — no DOM.
*/

/*
| A model response is identified by the turn, the agent scope and the
| iteration that produced it; every tool event emitted during that action
| carries the same three fields. `execution_key` is accepted when present
| so newer servers can provide an explicit stable key.
*/
export function messageExecutionKey(value) {

    if (value.execution_key || value.ai_message_id) {
        return value.execution_key || value.ai_message_id;
    }

    if (!value.turn_id) {
        return null;
    }

    return [
        value.turn_id,
        value.scope || value.agent || "main_agent",
        value.iteration ?? "all"
    ].join("|");
}


/*
| Older session files did not store turn_id on reasoning messages.
| Recovering it from the nearest preceding user message lets those
| sessions use the per-iteration renderer too.
*/
export function normalizeConversationMessage(message, previous = []) {

    if (!message || typeof message !== "object") {
        return message;
    }

    const normalized = { ...message };

    if (normalized.role !== "assistant" || !["model", "thinking"].includes(normalized.kind)) {
        return normalized;
    }

    if (!normalized.turn_id && normalized.execution_key) {
        normalized.turn_id = String(normalized.execution_key).split("|")[0];
    }

    if (!normalized.turn_id) {

        for (let index = previous.length - 1; index >= 0; index--) {

            const candidate = previous[index];

            if (candidate.role === "user" && candidate.turn_id) {
                normalized.turn_id = candidate.turn_id;
                break;
            }
        }
    }

    if (normalized.turn_id && !normalized.execution_key) {
        normalized.execution_key = messageExecutionKey(normalized);
    }

    return normalized;
}


export function normalizeConversationMessages(messages) {

    const normalized = [];

    for (const message of Array.isArray(messages) ? messages : []) {
        normalized.push(normalizeConversationMessage(message, normalized));
    }

    return normalized;
}


const TURN_EVENT_TYPES = new Set([
    "agent:iteration",
    "agent:action",
    "tool:graph",
    "tool:start",
    "tool:end",
    "delegation:start",
    "delegation:end",
    "run:malformed",
    "run:interim_final",
    "run:plan_only_detected"
]);


export const TURN_REFRESH_TYPES = new Set([
    "agent:iteration",
    "agent:action",
    "tool:start",
    "tool:end",
    "delegation:start",
    "delegation:end",
    "run:malformed",
    "run:interim_final",
    "run:plan_only_detected"
]);


/*
| Groups the relevant events by execution key in one pass, so drawing a
| conversation is linear in the number of events instead of scanning the
| whole list once per message. A "turn|all" fallback key collects every
| relevant event of the turn (sessions written before model messages
| were stored).
*/
export function indexTurnEvents(events) {

    const byKey = new Map();
    const byTurn = new Map();

    for (const event of events) {

        if (!TURN_EVENT_TYPES.has(event.type)) continue;

        const key = messageExecutionKey(event);

        if (key) {
            if (!byKey.has(key)) byKey.set(key, []);
            byKey.get(key).push(event);
        }

        if (event.turn_id) {
            if (!byTurn.has(event.turn_id)) byTurn.set(event.turn_id, []);
            byTurn.get(event.turn_id).push(event);
        }
    }

    return executionKey => {

        if (!executionKey) return [];

        const parts = executionKey.split("|");

        if (parts.length === 2 && parts[1] === "all") {
            return byTurn.get(parts[0]) || [];
        }

        return byKey.get(executionKey) || [];
    };
}


/*
| Which model wrote an assistant message: its own record, else the model
| response of the same step, else the last main-agent response of its turn
| (a turn's final answer is written by the model that ran the turn).
*/
export function modelsOf(messages) {

    const byKey = new Map();
    const byTurn = new Map();

    for (const message of messages) {
        if (message.role !== "assistant" || !message.model) continue;
        if (message.execution_key) byKey.set(message.execution_key, message.model);
        if (message.turn_id && (!message.agent || message.agent === "main_agent")) byTurn.set(message.turn_id, message.model);
    }

    return message => (message.role === "assistant"
        ? message.model || byKey.get(message.execution_key) || byTurn.get(message.turn_id) || null
        : null);
}


/*
| The tokens the model responses used, summed per step (execution key)
| and per turn: { ofKey(key), ofTurn(turnId) } → { prompt_tokens,
| completion_tokens, cached_tokens, requests, estimated } or null. A
| response's usage is on its "model" message, or on its reasoning when it
| only reasoned, so nothing is counted twice.
*/
export function usageIndex(messages) {

    const byKey = new Map();
    const byTurn = new Map();

    const add = (map, key, usage) => {
        if (!key) return;
        const sum = map.get(key) || { prompt_tokens: 0, completion_tokens: 0, cached_tokens: 0, requests: 0, estimated: 0 };
        sum.prompt_tokens += Number(usage.prompt_tokens) || 0;
        sum.completion_tokens += Number(usage.completion_tokens) || 0;
        sum.cached_tokens += Number(usage.cached_tokens) || 0;
        sum.requests += 1;
        if (usage.estimated === true) sum.estimated += 1;
        if (usage.sections && typeof usage.sections === "object") {
            sum.sections = sum.sections || {};
            for (const [name, tokens] of Object.entries(usage.sections)) {
                if (Number.isFinite(tokens)) sum.sections[name] = (sum.sections[name] || 0) + tokens;
            }
        }
        map.set(key, sum);
    };

    for (const message of messages) {
        const usage = message.usage;
        if (message.role !== "assistant" || !usage || !Number.isFinite(usage.prompt_tokens)) continue;
        add(byKey, message.execution_key || messageExecutionKey(message), usage);
        add(byTurn, message.turn_id, usage);
    }

    return { ofKey: key => byKey.get(key) || null, ofTurn: turnId => byTurn.get(turnId) || null };
}


/*
| The conversation as a list of items to draw: one execution block per
| model response that did something (a tool call, a delegation, a retry),
| placed before the reasoning that produced it; every message except raw
| model envelopes; and, for old sessions, a turn-wide block under a user
| message whose turn has no stored model response. A response that only
| answered has no block: an empty "0/0 done" said nothing.
*/
export function conversationItems(messages, eventsOf) {

    const items = [];

    const assistantTurns = new Set(
        messages
            .filter(message =>
                message.role === "assistant" &&
                ["model", "thinking"].includes(message.kind) &&
                message.turn_id)
            .map(message => message.turn_id)
    );

    const rendered = new Set();

    const block = key => {

        if (rendered.has(key)) return;

        const events = eventsOf(key);

        if (executionSteps(events).length > 0) {
            items.push({ type: "execution", key, events });
            rendered.add(key);
        }
    };

    messages.forEach((message, index) => {

        const isExecution =
            message.role === "assistant" && ["model", "thinking"].includes(message.kind);

        if (isExecution) {
            const key = messageExecutionKey(message);
            if (key) block(key);
        }

        if (message.kind !== "model") {
            items.push({ type: "message", key: `m${index}`, message });
        }

        if (message.role === "user" && message.turn_id && !assistantTurns.has(message.turn_id)) {
            block(`${message.turn_id}|all`);
        }
    });

    return items;
}


/* the argument that says what a call worked on, in the order tried */
const DETAIL_KEYS = Object.freeze([
    "path", "file_path", "file", "paths", "command", "cmd", "query", "pattern", "url",
    "skill", "name", "target", "ref", "branch", "task", "message"
]);


function detailOf(event) {

    let args = event.arguments;

    if (args === undefined && typeof event.arguments_preview === "string") {
        try {
            args = JSON.parse(event.arguments_preview);
        } catch {
            /* cut preview: take the first "key": "value" of a known key */
            for (const key of DETAIL_KEYS) {
                const match = new RegExp(`"${key}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`).exec(event.arguments_preview);
                if (match) return match[1];
            }
            return "";
        }
    }

    if (typeof args === "string") return args;
    if (!args || typeof args !== "object") return "";

    for (const key of DETAIL_KEYS) {
        const value = args[key];
        if (typeof value === "string" && value.trim() !== "") return value;
        if (Array.isArray(value) && value.length && value.every(item => typeof item === "string")) return value.join(", ");
    }

    const first = Object.values(args).find(value => typeof value === "string" && value.trim() !== "");

    return first || "";
}


function oneLine(text, max = 160) {

    const line = String(text || "").replace(/\s+/g, " ").trim();

    return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}


/*
| The tool calls of one execution block as steps, in the order they
| started: { id, name, agent, status: running|done|failed|retry, detail,
| duration, error, exitCode, callKey, kind }. A call is one step however
| many lifecycle events it has; a result without its start (after a
| reconnect) is still one step. A malformed answer the runtime retried is
| a step too, and so is each delegation (kind "delegate": the sub-agent's
| scope, its task, done when delegation:end says so).
*/
export function executionSteps(events) {

    const steps = [];
    const byId = new Map();

    for (const event of events || []) {

        if (event.type === "run:malformed") {
            steps.push({ id: `retry-${steps.length}`, name: "retry", status: "retry", detail: oneLine(event.reason || "unreadable answer") });
            continue;
        }

        /* RT-02: the answer the model gave before the plan gate kept the
           run going is delivered in full, as a step of its block */
        if (event.type === "run:interim_final") {
            const text = String(event.response || "");
            steps.push({ id: `interim-${steps.length}`, kind: "interim", name: "interim answer", status: "done", detail: oneLine(text), text, openSteps: event.open_steps });
            continue;
        }

        /* RT-14: plan-only detection is shown in the first-page chat too */
        if (event.type === "run:plan_only_detected") {
            steps.push({ id: `plan-only-${steps.length}`, kind: "plan-only", name: "plan-only request", status: "done", detail: "plan-only request: the run starts in plan mode" });
            continue;
        }

        if (event.type === "delegation:start") {
            for (const item of event.delegations || []) {
                const id = `delegate:${item.id}`;
                if (byId.has(id)) continue;
                const step = { id, kind: "delegate", name: "delegate", agent: item.scope || item.agent || "", status: "running", detail: oneLine(item.task) };
                byId.set(id, step);
                steps.push(step);
            }
            continue;
        }

        if (event.type === "delegation:end") {
            const id = `delegate:${event.id}`;
            let step = byId.get(id);
            if (!step) {
                step = { id, kind: "delegate", name: "delegate", agent: event.agent || "", status: "running", detail: oneLine(event.delegate?.task || "") };
                byId.set(id, step);
                steps.push(step);
            }
            step.status = event.success === false ? "failed" : "done";
            step.duration = event.skipped ? undefined : Number.isFinite(event.duration_ms) ? event.duration_ms : undefined;
            step.error = event.success === false ? oneLine(`${event.skipped ? "skipped: " : ""}${event.error || "failed"}`, 200) : "";
            continue;
        }

        if (event.type !== "tool:start" && event.type !== "tool:end") continue;

        const id = event.id || `${event.name || "tool"}-${steps.length + 1}`;
        let step = byId.get(id);

        if (!step) {
            step = { id, name: event.name || "tool", agent: event.agent || event.scope || "", status: "running", detail: "" };
            byId.set(id, step);
            steps.push(step);
        }

        if (!step.detail) step.detail = oneLine(detailOf(event));
        if (event.call_key) step.callKey = event.call_key;

        if (event.type === "tool:end") {
            step.status = event.success === false ? "failed" : "done";
            step.duration = Number.isFinite(event.duration_ms) ? event.duration_ms : undefined;
            step.error = event.success === false ? oneLine(event.error || "failed", 200) : "";
            step.exitCode = event.exit_code || 0;
        }
    }

    return steps;
}


/*
| "2 tool calls · 1/2 done · 1 failed · 1.5 s", "2 delegations · 2/2 done
| · 4.1 s", "1 retried": only what the block holds. Delegations run side by
| side, so their time is the longest one, not the sum.
*/
export function stepsSummary(steps) {

    const work = steps.filter(step => step.status !== "retry" && step.kind !== "interim" && step.kind !== "plan-only");
    const delegations = work.filter(step => step.kind === "delegate");
    const calls = work.length - delegations.length;
    const done = work.filter(step => step.status === "done").length;
    const failed = work.filter(step => step.status === "failed").length;
    const running = work.filter(step => step.status === "running").length;
    const retried = steps.filter(step => step.status === "retry").length;
    const time = work.filter(step => step.kind !== "delegate").reduce((sum, step) => sum + (step.duration || 0), 0) +
        Math.max(0, ...delegations.map(step => step.duration || 0));
    const plural = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`;
    const parts = [
        calls || (!delegations.length && !retried) ? plural(calls, "tool call") : "",
        delegations.length ? plural(delegations.length, "delegation") : "",
        !work.length ? "" : running ? `${running} running` : `${done}/${work.length} done`,
        failed ? `${failed} failed` : "",
        retried ? `${retried} retried` : "",
        time ? (time < 1000 ? `${time} ms` : `${(time / 1000).toFixed(1)} s`) : ""
    ].filter(Boolean);

    return { calls, delegations: delegations.length, done, failed, running, retried, time, text: parts.join(" · ") };
}


/*
| What each turn's task changed, from the run:snapshot event of its end
| (files, added, removed, run_id), by turn id.
*/
export function turnChanges(events) {

    const byTurn = new Map();

    for (const event of events || []) {
        if (event.type === "run:snapshot" && event.phase === "after" && event.turn_id && Number.isFinite(event.files)) {
            byTurn.set(event.turn_id, { run_id: event.run_id, files: event.files, added: event.added || 0, removed: event.removed || 0 });
        }
    }

    return turnId => (turnId ? byTurn.get(turnId) || null : null);
}


/*
| A sent message was edited or deleted: the conversation goes back to just
| before it, and the removed turns' events go with it (an edit's new turn
| then arrives as usual).
*/
export function rewindTranscript(state, event) {

    const at = state.messages.findIndex(message =>
        message && message.role === "user" && message.turn_id === event.turn_id && message.kind !== "correction");

    if (at !== -1) {
        state.messages = state.messages.slice(0, at);
    }

    const gone = new Set(event.removed_turns || []);

    if (gone.size > 0) {
        state.events = state.events.filter(item => !(item.turn_id && gone.has(item.turn_id)));
    }
}


/* a message the operator sent (not a correction to a running turn): the
   ones Edit and Delete are offered on (message-actions.js) */
export function isRewindable(message) {

    return Boolean(
        message &&
        message.role === "user" &&
        message.turn_id &&
        (message.kind || "message") !== "correction"
    );
}
