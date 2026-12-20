"use strict";

/*
|--------------------------------------------------------------------------
| LLMProvider - the provider interface (roadmap P1-1)
|--------------------------------------------------------------------------
|
| Every adapter extends this class and implements four hooks:
|
|   defaultBaseUrl(spec)          the vendor endpoint when none is set
|   buildHttp(request, stream)    -> { url, headers, body }
|   parseResponse(json, request)  -> chat.completion answer
|   readStream(response, request, onDelta) -> chat.completion answer
|
| complete(request, { signal, onDelta, timeoutMs }) runs one request: it
| does not retry failures (the ProviderRouter does), it turns every
| failure into a ProviderError, and with request.stream it reports deltas
| ({ type: "text", text } | { type: "reasoning", text } |
| { type: "tool_call", index, id, name, arguments }) while it assembles
| the same final answer a non-streamed call returns. Adapters that read
| reasoning (the OpenAI-compatible family) also keep it on the answer as
| message.reasoning_content; Anthropic maps its thinking blocks the same
| way (thinking_delta when streamed). Gemini, Ollama, Bedrock and the
| Responses API do not map their thinking fields yet — document-only.
|
| A spec is plain data: { provider, baseUrl, apiKey, model, temperature,
| headers, promptCaching, timeoutMs, ...adapter options }. It comes from
| settings (ProviderConfig), never from the environment directly.
|
| The one repeat complete() makes itself is for a refusal of an optional
| parameter ("temperature is disabled for this model"): the request goes
| again without it, and the model is remembered (RequestCompatibility).
| Messages always go out with the chat format's fields only.
|--------------------------------------------------------------------------
*/

const { ProviderError } = require("./ProviderError");
const { httpTransport } = require("./HttpTransport");
const { estimateRequestTokens } = require("./TokenCounter");
const compatibility = require("./RequestCompatibility");
const BestEffort = require("../runtime/BestEffort");


function trimSlash(value) {
    return String(value || "").replace(/\/+$/, "");
}


/*
| RT-04: a PROVIDERS entry's maxTokens is that endpoint's output
| ceiling. A request never asks for more, and a request with no limit
| of its own carries the ceiling, so every request names one.
*/
function cappedMaxTokens(requested, ceiling) {

    const asked = Number(requested) > 0 ? Number(requested) : 0;
    const cap = Number(ceiling) > 0 ? Number(ceiling) : 0;

    if (!cap) return asked;

    return asked ? Math.min(asked, cap) : cap;
}


class LLMProvider {

    constructor(spec = {}, deps = {}) {

        this.spec = { ...spec };

        this.name = spec.provider || this.constructor.providerName || "unknown";

        this.baseUrl = trimSlash(spec.baseUrl || this.defaultBaseUrl(spec));

        this.apiKey = spec.apiKey || "";

        this.model = spec.model || "";

        this.temperature = spec.temperature;

        this.headers =
            spec.headers && typeof spec.headers === "object"
                ? { ...spec.headers }
                : {};

        this.promptCaching = spec.promptCaching !== false;

        this.timeoutMs = Number(spec.timeoutMs) > 0 ? Number(spec.timeoutMs) : 0;

        this.transport = deps.transport || httpTransport;
    }


    defaultBaseUrl() {
        return "";
    }


    capabilities() {

        return {
            streaming: true,
            tools: true,
            vision: true,
            promptCaching: "none",
            tokenCount: "estimate",
            responseFormat: false
        };
    }


    describe() {

        return {
            provider: this.name,
            model: this.model,
            baseUrl: this.baseUrl,
            capabilities: this.capabilities()
        };
    }


    prepare(request) {

        if (!request || !Array.isArray(request.messages) || request.messages.length === 0) {

            throw new ProviderError(
                "a provider request needs at least one message",
                { provider: this.name, code: "invalid_request", retryable: false }
            );
        }

        const temperature =
            request.temperature !== undefined && request.temperature !== null
                ? request.temperature
                : this.temperature;

        return {
            ...request,
            messages: compatibility.wireMessages(request.messages),
            model: request.model || this.model,
            temperature:
                Number.isFinite(temperature) && temperature >= 0
                    ? temperature
                    : undefined,
            maxTokens: cappedMaxTokens(request.maxTokens, this.spec.maxTokens)
        };
    }


    requireBaseUrl() {

        if (!this.baseUrl) {

            throw new ProviderError(
                `${this.name} needs a base URL (set AGENT_BASE_URL or the baseUrl of the route)`,
                { provider: this.name, code: "missing_base_url", retryable: false }
            );
        }

        return this.baseUrl;
    }


    async complete(request, options = {}) {

        /* one repeat per optional parameter at most: there are six */
        for (let attempt = 0; ; attempt++) {

            const prepared = compatibility.applyLearned(this, this.prepare(request));

            try {

                return await this.completePrepared(prepared, options);

            } catch (error) {

                const adjustment =
                    attempt < 6 && !(options.signal && options.signal.aborted)
                        ? compatibility.adjustmentFor(error, prepared)
                        : null;

                if (!adjustment || !compatibility.learn(this, prepared, adjustment)) {
                    throw error;
                }
            }
        }
    }


    async completePrepared(prepared, options = {}) {

        const stream = prepared.stream === true;

        const http = this.buildHttp(prepared, stream);

        const response = await this.send(http, options);

        if (stream) {

            try {

                return await this.readStream(response, prepared, options.onDelta || (() => {}));

            } catch (error) {

                if (error instanceof ProviderError) {
                    throw error;
                }

                throw new ProviderError(
                    `${this.name} stream failed: ${error && error.message}`,
                    { provider: this.name, code: "stream_failed", retryable: true, cause: error }
                );
            }
        }

        const text = await response.text();

        let body;

        try {

            body = text ? JSON.parse(text) : {};

        } catch {

            throw new ProviderError(
                `${this.name} answered with a body that is not JSON`,
                { provider: this.name, status: response.status, code: "invalid_json", retryable: true }
            );
        }

        return this.parseResponse(body, prepared);
    }


    async send(http, options = {}) {

        let response;

        try {

            response = await this.transport.request({
                method: http.method || "POST",
                url: http.url,
                headers: http.headers,
                body: http.body,
                signal: options.signal,
                timeoutMs: Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : this.timeoutMs
            });

        } catch (error) {

            if (error instanceof ProviderError) {
                throw error;
            }

            const aborted = Boolean(options.signal && options.signal.aborted);

            const timedOut = Boolean(error && error.name === "TimeoutError");

            throw new ProviderError(
                `${this.name} request failed: ${error && error.message}`,
                {
                    provider: this.name,
                    code: aborted ? "aborted" : timedOut ? "timeout" : "network",
                    retryable: !aborted,
                    cause: error
                }
            );
        }

        if (response.status < 200 || response.status >= 300) {

            /* the status alone describes the failure; any body text is bonus */
            const text = await BestEffort.settle(response.text()) || "";

            throw ProviderError.fromHttp(this.name, response.status, response.header, text);
        }

        return response;
    }


    /* Estimated by default; adapters with a count endpoint override it. */
    /* A native count endpoint is optional: any failure answers null so the
       caller falls back to the estimate. */
    async nativeTokenCount(probe) {

        try {
            return await probe();
        } catch {
            return null;
        }
    }


    async countTokens(request) {

        return {
            tokens: estimateRequestTokens(request),
            method: "estimate"
        };
    }


    jsonHeaders(stream) {

        return {
            "content-type": "application/json",
            accept: stream ? "text/event-stream" : "application/json"
        };
    }
}


module.exports = {
    LLMProvider,
    trimSlash
};
