"use strict";


/*
| What kind of failure a model-list load was (C3-3 / G6-2): the picker
| says what to fix instead of showing the raw message alone.
|   auth          the provider refused the key (HTTP 401/403)
|   not_found     no model list at that URL (HTTP 404)
|   rate_limited  HTTP 429
|   upstream      the provider failed (HTTP 5xx)
|   bad_response  the endpoint answered, but not with a model list
|   unreachable   no answer: refused, DNS, timeout, reset
|   config        our own settings are incomplete or wrong (status 400)
|   unknown       anything else
*/
function catalogErrorKind(error) {

    if (!error) return "unknown";
    if (typeof error.kind === "string" && error.kind) return error.kind;

    const upstream = Number(error.upstreamStatus) || 0;

    if (upstream === 401 || upstream === 403) return "auth";
    if (upstream === 404) return "not_found";
    if (upstream === 429) return "rate_limited";
    if (upstream >= 500) return "upstream";
    if (upstream) return "unknown";

    const text = `${error.code || ""} ${error.name || ""} ${error.message || ""} ${error.cause?.code || ""}`;

    if (/did not return valid JSON|no model list/i.test(text)) return "bad_response";
    if (/ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ECONNRESET|EHOSTUNREACH|ENETUNREACH|AbortError|TimeoutError|timed? ?out|fetch failed|socket hang up/i.test(text)) return "unreachable";
    if (Number(error.status) === 400 || error.code === "no_endpoint") return "config";

    return "unknown";
}


module.exports = { catalogErrorKind };
