/*
| Presentation formatters shared by the views. Pure functions of their
| arguments: no DOM, no state.
*/

export function shorten(value, max = 90) {

    const text =
        typeof value === "string"
            ? value
            : JSON.stringify(value ?? "");

    return text.length > max
        ? `${text.slice(0, max)}…`
        : text;
}


export function singleLine(value, max = 90) {

    const text =
        String(value || "")
            .replace(/\s+/g, " ")
            .trim();

    return text.length > max
        ? `${text.slice(0, max)}…`
        : text || "Untitled task";
}


export function formatDuration(ms) {

    const value = Number(ms) || 0;

    return value < 1000 ? `${value} ms` : `${(value / 1000).toFixed(1)} s`;
}


/* a token count the way the console shows it: 380, 12.4k, 1.25M */
export function formatTokens(value) {

    const n = Math.max(0, Math.round(Number(value) || 0));

    if (n < 1000) return String(n);
    if (n < 999500) return `${(n / 1000).toFixed(n < 99950 ? 1 : 0).replace(/\.0$/, "")}k`;

    return `${(n / 1e6).toFixed(n < 1e7 ? 2 : 1).replace(/\.?0+$/, "")}M`;
}


/*
| A request's (or a sum's) tokens, short: "12.4k in · 380 out", "~" in front when
| the endpoint sent no usage and they were estimated; and the long form
| for a tooltip. Tokens only, never a price.
*/
export function tokensText(usage) {

    if (!usage || !Number.isFinite(usage.prompt_tokens)) return "";

    return `${usage.estimated ? "~" : ""}${formatTokens(usage.prompt_tokens)} in · ${formatTokens(usage.completion_tokens)} out`;
}


/*
| The estimated split of the input tokens: "system 3.1k · tools 2.2k ·
| history 7k · user 150". Always an estimate — the sections are counted
| locally, the total is the endpoint's.
*/
export function sectionLine(sections) {

    if (!sections || typeof sections !== "object") return "";

    const entries = Object.entries(sections).filter(([, value]) => Number.isFinite(value) && value > 0);

    if (entries.length === 0) return "";

    return entries.map(([name, value]) => `${name} ${formatTokens(value)}`).join(" · ");
}


export function tokensTitle(usage, what = "this request") {

    if (!usage || !Number.isFinite(usage.prompt_tokens)) return "";

    const n = value => Math.round(Number(value) || 0).toLocaleString("en-US");
    const requests = usage.requests > 1 ? ` (${usage.requests} requests)` : "";
    const cached = usage.cached_tokens > 0 ? `, ${n(usage.cached_tokens)} of them cached` : "";
    const split = sectionLine(usage.sections);
    const breakdown = split ? `\n≈ by section: ${split}` : "";
    const estimated = usage.estimated === true || usage.estimated > 0
        ? usage.requests > 1 && usage.estimated < usage.requests
            ? `\n${usage.estimated} of the requests estimated: the endpoint sent no usage`
            : "\nestimated: the endpoint sent no usage"
        : "";

    return `Tokens of ${what}${requests}: ${n(usage.prompt_tokens)} input${cached} · ${n(usage.completion_tokens)} output${breakdown}${estimated}`;
}


export function statusIcon(status) {

    return status === "running"
        ? "◌"
        : status === "failed"
            ? "✕"
            : status === "skipped"
                ? "–"
                : status === "exit" || status === "warned"
                    ? "!"
                    : "✓";
}


export const SHAPE_LABEL = Object.freeze({
    single: "single call",
    parallel: "parallel",
    sequential: "sequential",
    graph: "dependency graph"
});


export const WHO = Object.freeze({
    user: "you",
    assistant: "agent"
});


/* wall-clock time of an event, the way every panel has always shown it */
export function clock(at) {

    return new Date(at).toLocaleTimeString("en-GB", { hour12: false });
}


export function plural(count, word) {

    return `${count} ${word}${count === 1 ? "" : "s"}`;
}


export function describeSession(session) {

    return `${session.turns || 0} turn${
        (session.turns || 0) === 1 ? "" : "s"
    } · ${session.events || 0} events · ${
        new Date(session.updated_at).toLocaleString("en-GB", {
            hour12: false
        })
    }`;
}


/* one line of a turn's execution block */
export function eventLabel(event) {

    switch (event.type) {

        case "agent:iteration":
            return `iter ${event.iteration} · ${event.agent || event.scope}`;

        case "agent:action":
            if (event.action === "delegate" && event.delegate) {
                const target = event.delegate.agent ? ` → ${event.delegate.agent}` : "";
                const task = event.delegate.task ? `: ${String(event.delegate.task).slice(0, 90)}` : "";
                return `action: delegate${target}${task}`;
            }
            return `action: ${event.action}`;

        case "tool:start":
            return event.id ? `start (${event.id})` : "start";

        case "tool:end":
            return event.success === false
                ? (event.error ? String(event.error).slice(0, 60) : "failed")
                : "done";

        case "run:malformed":
            return `retry: ${String(event.reason || "").slice(0, 60)}`;

        default:
            return event.type;
    }
}
