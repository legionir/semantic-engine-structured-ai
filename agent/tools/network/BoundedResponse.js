"use strict";

async function readNodeResponse(response, limit, signal) {
    const decoder = new TextDecoder();
    const byteLimit = Math.max(1, Math.ceil(limit * 4));
    let bytes = 0;
    let text = "";
    let truncated = false;
    const abort = () => response.destroy(Object.assign(new Error("request aborted"), { name: "AbortError" }));
    if (signal?.aborted) abort();
    else signal?.addEventListener("abort", abort, { once: true });
    try {
        for await (const chunk of response) {
            const keep = Math.min(chunk.length, byteLimit - bytes);
            bytes += keep;
            text += decoder.decode(chunk.subarray(0, keep), { stream: true });
            if (keep < chunk.length || text.length > limit) {
                truncated = true;
                break;
            }
        }
        text += decoder.decode();
        return { text: text.slice(0, limit), bytes, truncated: truncated || text.length > limit };
    } finally {
        signal?.removeEventListener("abort", abort);
    }
}

module.exports = { readNodeResponse };
