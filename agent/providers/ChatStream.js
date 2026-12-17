"use strict";

/*
|--------------------------------------------------------------------------
| Streamed chat completions and their timeouts (plan P5)
|--------------------------------------------------------------------------
|
| A model on a CPU can take minutes before its first token and then write
| slowly for many more. One total timeout either kills that run or lets a
| dead connection hang for as long; two separate clocks do neither:
|
|   - first token: from the request until the first bytes of the answer
|     (MODEL_FIRST_TOKEN_TIMEOUT_MS, 5 minutes by default);
|   - idle: the longest silence between two chunks once the answer has
|     started (MODEL_IDLE_TIMEOUT_MS, 60 seconds by default).
|
| A server that ignores stream:true and answers with plain JSON is read as
| before; the first-token clock then bounds the whole wait.
|
| readChatCompletion() turns an OpenAI-compatible event stream into the
| same chat.completion object a non-streamed request returns, so nothing
| downstream changes, and reports the text as it arrives through onDelta.
|--------------------------------------------------------------------------
*/

const { readSse } = require("./StreamReaders");
const { RepetitionGuard } = require("./RepetitionGuard");
const UsageRepository = require("../persistence/UsageRepository");


function adaptiveIdleTimeout(provider, model, configuredMs) {

    const stats = UsageRepository.ttfbStats(provider, model);
    if (stats.samples === 0) return Number(configuredMs) || 0;
    return Math.min(600000, Math.max(Number(configuredMs) || 0, stats.median_ms * 2, stats.max_ms * 2));
}


/* Aborts its signal when the first chunk or the next one is late. */
class StreamWatchdog {

    constructor({ firstTokenMs, idleMs, provider = null, model = null, deferStart = false }) {

        this.firstTokenMs = firstTokenMs;
        this.idleMs = adaptiveIdleTimeout(provider, model, idleMs);
        this.defaultIdleMs = this.idleMs;
        this.controller = new AbortController();
        this.signal = this.controller.signal;
        this.reason = null;
        this.started = false;
        this.armed = false;
        this.timer = null;

        if (!deferStart) {
            this.start();
        }
    }


    start() {

        if (this.armed || this.reason) return;
        this.armed = true;
        this.arm(this.firstTokenMs, () => `the model sent nothing for ${this.firstTokenMs} ms (MODEL_FIRST_TOKEN_TIMEOUT_MS)`);
    }

    arm(ms, describe) {

        if (this.reason) return;
        clearTimeout(this.timer);
        this.timer = null;

        if (!(ms > 0)) return;

        this.timer = setTimeout(() => {
            this.reason = describe();
            this.controller.abort(new Error(this.reason));
        }, ms);

        if (typeof this.timer.unref === "function") this.timer.unref();
    }

    /* RT-09: a PROVIDERS entry's own idleTimeoutMs replaces the global
       one for the attempt that goes to it; an attempt without one goes
       back to the global value */
    useIdle(ms) {

        this.idleMs = Number(ms) > 0 ? Number(ms) : this.defaultIdleMs;
    }

    /* a chunk arrived: from now on only silence counts */
    touch() {

        this.started = true;
        this.armed = true;
        this.arm(this.idleMs, () => `the model stopped sending for ${this.idleMs} ms in the middle of its answer (MODEL_IDLE_TIMEOUT_MS)`);
    }

    /* stopped for another reason than time (kind "repetition": a generation loop) */
    trip(reason, kind = null) {

        if (this.reason) return;
        this.stop();
        this.reason = reason;
        this.kind = kind;
        this.controller.abort(new Error(reason));
    }

    stop() {

        clearTimeout(this.timer);
        this.timer = null;
    }
}


/* both signals, for Node versions without AbortSignal.any */
function anySignal(signals) {

    const present = signals.filter(Boolean);

    if (typeof AbortSignal.any === "function") return AbortSignal.any(present);

    const controller = new AbortController();
    for (const signal of present) {
        if (signal.aborted) {
            controller.abort(signal.reason);
            break;
        }
        signal.addEventListener("abort", () => controller.abort(signal.reason), { once: true });
    }
    return controller.signal;
}


/* the chunks of the body, each one resetting the watchdog */
async function* watched(chunks, watchdog) {

    for await (const chunk of chunks) {
        watchdog.touch();
        yield chunk;
    }
}


function mergeToolCall(calls, delta) {

    const index = Number.isInteger(delta.index) ? delta.index : calls.length;
    const call = calls[index] || (calls[index] = { id: "", type: "function", function: { name: "", arguments: "" } });

    if (delta.id) call.id = delta.id;
    if (delta.type) call.type = delta.type;
    if (delta.function && delta.function.name) call.function.name += delta.function.name;
    if (delta.function && typeof delta.function.arguments === "string") call.function.arguments += delta.function.arguments;
}


/*
| Reads an OpenAI-compatible response. Returns { text } for a plain JSON
| body (the caller parses it as before) or { data } assembled from an
| event stream. onDelta({ text, reasoning }) receives each piece of text.
*/
async function readChatCompletion(response, { watchdog, onDelta = () => {}, deltas = null }) {

    const type = String(response.header("content-type") || "").toLowerCase();

    if (!type.includes("text/event-stream")) {
        const text = await response.text();
        watchdog.touch();
        return { text };
    }

    if (deltas) onDelta = delta => deltas.push(delta);

    const message = { role: "assistant", content: "" };
    const calls = [];
    let reasoning = "";
    let finishReason = null;
    let complete = false;
    let usage = null;
    let model = null;
    let id = null;

    for await (const event of readSse(watched(response.body, watchdog))) {

        if (event.data.trim() === "[DONE]") {
            complete = true;
            break;
        }

        let chunk;
        try {
            chunk = JSON.parse(event.data);
        } catch {
            continue;
        }

        if (chunk.error) {
            const failure = new Error(`API Error in stream: ${JSON.stringify(chunk.error).slice(0, 300)}`);
            failure.retryable = true;
            throw failure;
        }

        id = id || chunk.id || null;
        model = model || chunk.model || null;
        if (chunk.usage) usage = chunk.usage;

        const choice = Array.isArray(chunk.choices) ? chunk.choices[0] : null;
        if (!choice) continue;

        const delta = choice.delta || choice.message || {};

        if (typeof delta.content === "string" && delta.content !== "") {
            message.content += delta.content;
            onDelta({ text: delta.content });
        }

        const thinking = delta.reasoning_content ?? delta.reasoning;
        if (typeof thinking === "string" && thinking !== "") {
            reasoning += thinking;
            onDelta({ reasoning: thinking });
        }

        if (Array.isArray(delta.tool_calls)) {
            for (const call of delta.tool_calls) {
                mergeToolCall(calls, call);
                /* native tool calls loop too: their arguments are watched, not shown */
                if (call.function && typeof call.function.arguments === "string" && call.function.arguments !== "") onDelta({ call: call.function.arguments });
            }
        }

        if (choice.finish_reason) finishReason = choice.finish_reason;
    }

    if (!complete && !finishReason) {
        throw Object.assign(new Error("The model stream ended without a terminal response"), { retryable: true });
    }
    if (deltas) deltas.flush();
    if (calls.length > 0) message.tool_calls = calls.filter(Boolean);
    if (reasoning !== "") message.reasoning_content = reasoning;
    if (message.content === "" && message.tool_calls) message.content = null;

    return {
        data: {
            id,
            object: "chat.completion",
            model,
            choices: [{ index: 0, message, finish_reason: finishReason }],
            ...(usage ? { usage } : {})
        }
    };
}


/*
| model:delta for the console, at most every intervalMs: a stream of
| hundreds of one-word chunks becomes a few events a second.
*/
function throttledDeltas(emit, intervalMs = 150) {

    let text = "";
    let reasoning = "";
    let chars = 0;
    let last = 0;

    const flush = () => {
        if (text === "" && reasoning === "") return;
        emit({ text, reasoning, chars });
        text = "";
        reasoning = "";
        last = Date.now();
    };

    return {
        push(delta) {
            text += delta.text || "";
            reasoning += delta.reasoning || "";
            chars += (delta.text || "").length;
            if (Date.now() - last >= intervalMs) flush();
        },
        flush,
        get chars() {
            return chars;
        }
    };
}


/*
| Everything one request needs for P5: whether to stream, the watchdog,
| the combined abort signal, the throttled model:delta emitter and the
| sentence that explains an abort. deps: { settings, events }.
*/
function streamSession(deps, { agent, role, provider = null, model = null }, requestSignal, { deferWatchdog = false } = {}) {

    const streaming = deps.settings.get("MODEL_STREAM") === true;
    const watchdog = new StreamWatchdog({
        firstTokenMs: deps.settings.get("MODEL_FIRST_TOKEN_TIMEOUT_MS"),
        idleMs: deps.settings.get("MODEL_IDLE_TIMEOUT_MS"),
        provider,
        model,
        deferStart: deferWatchdog
    });
    const deltas = throttledDeltas(delta => deps.events.emit("model:delta", { agent, role, ...delta }));

    /* RT-10/R17: time to the first chunk, for the usage view */
    const startedAt = Date.now();
    let firstDeltaAt = null;
    const rawPush = deltas.push;
    deltas.push = delta => {
        firstDeltaAt = firstDeltaAt || Date.now();
        rawPush(delta);
    };

    /* a model that writes the same text over and over is stopped and retried:
       the answer, its reasoning and native tool-call arguments, each watched on its own */
    if (deps.settings.get("MODEL_REPETITION_GUARD") !== false) {
        const guards = { text: new RepetitionGuard(), reasoning: new RepetitionGuard(), call: new RepetitionGuard() };
        const push = deltas.push;
        deltas.push = delta => {
            if (watchdog.signal.aborted) throw watchdog.signal.reason;
            push(delta);
            const loop = guards.text.push(delta.text) ||
                (guards.reasoning.push(delta.reasoning) || "").replace(/\)$/, ") in its reasoning") ||
                (guards.call.push(delta.call) ? "the model was stuck repeating the same text in a tool call" : "");
            if (loop) {
                watchdog.trip(`${loop} (MODEL_REPETITION_GUARD)`, "repetition");
                // Stop consuming immediately rather than waiting for transport cancellation.
                throw watchdog.signal.reason;
            }
        };
    }

    return {
        streaming,
        watchdog,
        start: () => watchdog.start(),
        deltas,
        signal: anySignal([requestSignal.signal, watchdog.signal]),

        /* ms until the first streamed chunk, or null when nothing streamed */
        ttfbMs: () => (firstDeltaAt ? firstDeltaAt - startedAt : null),

        /* the OpenAI-compatible body; usage is asked for so cost still counts */
        body: sent => (streaming ? { ...sent, stream: true, stream_options: { include_usage: true } } : sent),

        /* Guard routed tool arguments too, without emitting them to the console. */
        providerDelta: streaming
            ? delta => {
                watchdog.touch();
                if (delta.type === "text" && delta.text) deltas.push({ text: delta.text });
                if (delta.type === "reasoning" && delta.text) deltas.push({ reasoning: delta.text });
                if (delta.type === "tool_call" && typeof delta.arguments === "string" && delta.arguments) {
                    deltas.push({ call: delta.arguments });
                }
            }
            : undefined,

        /* a late first token or a silence says which, and how far it got;
           the partial text is never kept, the retry starts over */
        abortReason() {
            if (!watchdog.reason) return requestSignal.reason || "unknown reason";
            return deltas.chars > 0
                ? `${watchdog.reason}, after ${deltas.chars} characters; the partial answer was discarded`
                : watchdog.reason;
        }
    };
}


module.exports = { StreamWatchdog, adaptiveIdleTimeout, anySignal, readChatCompletion, throttledDeltas, streamSession };
