"use strict";

function retryTruncatedRequest({ request, data, alreadyRetried, settings, logs, failureContext, text, clip }) {

    const finishReason = data?.choices?.[0]?.finish_reason;
    const currentTokenLimit = Number(
        request.max_tokens ??
        request.max_completion_tokens ??
        settings.get("MAX_RESPONSE_TOKENS")
    );

    if (
        !["length", "max_tokens"].includes(finishReason) ||
        alreadyRetried ||
        !Number.isFinite(currentTokenLimit) ||
        currentTokenLimit <= 0 ||
        currentTokenLimit >= 200000
    ) {
        return null;
    }

    const nextTokenLimit = Math.min(
        200000,
        Math.max(currentTokenLimit + 1024, currentTokenLimit * 2)
    );

    if (nextTokenLimit <= currentTokenLimit) {
        return null;
    }

    const tokenLimitField =
        Object.prototype.hasOwnProperty.call(request, "max_completion_tokens")
            ? "max_completion_tokens"
            : "max_tokens";

    logs.record(
        "warn",
        "ai",
        `Model response was truncated at ${currentTokenLimit} tokens; retrying once with ${nextTokenLimit}`,
        failureContext({
            finish_reason: finishReason,
            previous_max_tokens: currentTokenLimit,
            retry_max_tokens: nextTokenLimit,
            response: clip(text, 1000)
        })
    );

    return { ...request, [tokenLimitField]: nextTokenLimit };
}

module.exports = { retryTruncatedRequest };
