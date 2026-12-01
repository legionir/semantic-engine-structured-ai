"use strict";

/*
|--------------------------------------------------------------------------
| Widget data
|--------------------------------------------------------------------------
|
| The server fetches a widget's source and returns only the values its
| fields name, so the browser never talks to another origin (the CSP
| keeps connect-src 'self') and an API's full response never leaves the
| server. A result is cached for the widget's refresh interval.
|
| The URL is checked before every fetch: http(s) only, no redirects, and
| — unless DASHBOARD_PRIVATE_SOURCES allows it — no loopback, private,
| link-local or otherwise internal address, so a widget cannot be used to
| read services on the server's own network.
*/

const dns = require("dns");
const net = require("net");
const BestEffort = require("../runtime/BestEffort");

/* one source answer: at most 1 MB, within 10 seconds */
const LIMITS = Object.freeze({ bytes: 1024 * 1024, timeoutMs: 10000 });

const cache = new Map();


function privateAddress(address) {

    if (net.isIPv4(address)) {
        const [a, b] = address.split(".").map(Number);
        return (
            a === 0 || a === 10 || a === 127 ||
            (a === 100 && b >= 64 && b <= 127) ||
            (a === 169 && b === 254) ||
            (a === 172 && b >= 16 && b <= 31) ||
            (a === 192 && b === 168) ||
            (a === 198 && (b === 18 || b === 19)) ||
            a >= 224
        );
    }

    const lower = address.toLowerCase();

    if (lower.startsWith("::ffff:")) {
        return privateAddress(lower.slice(7));
    }

    return (
        lower === "::" || lower === "::1" ||
        lower.startsWith("fc") || lower.startsWith("fd") ||
        lower.startsWith("fe8") || lower.startsWith("fe9") || lower.startsWith("fea") || lower.startsWith("feb") ||
        lower.startsWith("ff")
    );
}


async function assertPublic(url, allowPrivate) {

    if (allowPrivate) return;

    const host = url.hostname.replace(/^\[|\]$/g, "");
    const addresses =
        net.isIP(host)
            ? [{ address: host }]
            : await dns.promises.lookup(host, { all: true, verbatim: true });

    if (addresses.length === 0 || addresses.some(entry => privateAddress(entry.address))) {
        throw Object.assign(
            new Error(`${host} is a private or local address; set DASHBOARD_PRIVATE_SOURCES to allow it`),
            { status: 403 }
        );
    }
}


/* "a.b[0].c" or "a.b.0.c" */
function pick(value, pathText) {

    if (!pathText) return value;

    let current = value;

    for (const key of String(pathText).replace(/\[(\d+)\]/g, ".$1").split(".").filter(Boolean)) {
        if (current === null || current === undefined || typeof current !== "object") return undefined;
        current = current[key];
    }

    return current;
}


/* only what a field can show: a string, number or boolean */
function scalar(value) {

    if (value === null || value === undefined) return null;
    if (typeof value === "number" || typeof value === "boolean") return value;
    if (typeof value === "string") return value.slice(0, 500);

    return JSON.stringify(value).slice(0, 200);
}


function extract(widget, body) {

    const values = fields => (item) => fields.map(spec => scalar(pick(item, spec.path)));

    if (widget.display === "list") {
        const items = pick(body, widget.items);
        const array = Array.isArray(items) ? items : [];
        return { rows: array.slice(0, widget.limit).map(values(widget.fields)), total: array.length };
    }

    return { values: values(widget.fields)(body) };
}


async function readLimited(response) {

    const declared = Number(response.headers.get("content-length"));

    if (Number.isFinite(declared) && declared > LIMITS.bytes) {
        throw new Error("the source answered with more than 1 MB");
    }

    const reader = response.body.getReader();
    const chunks = [];
    let size = 0;

    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > LIMITS.bytes) {
            await BestEffort.settle(reader.cancel());
            throw new Error("the source answered with more than 1 MB");
        }
        chunks.push(Buffer.from(value));
    }

    return Buffer.concat(chunks).toString("utf8");
}


async function load(widget, options = {}) {

    if (!widget.source) {
        return { ok: true, values: [], fetched_at: null };
    }

    const key = `${widget.id}\n${widget.source.url}\n${JSON.stringify(widget.fields)}\n${widget.items || ""}`;
    const cached = cache.get(key);
    const now = Date.now();

    if (!options.force && cached && now - cached.at < cached.ttl) {
        return cached.result;
    }

    const url = new URL(widget.source.url);
    let result;

    try {

        await assertPublic(url, options.allowPrivate === true);

        const response = await (options.fetch || fetch)(url, {
            redirect: "manual",
            headers: { accept: "application/json", "user-agent": "structured-ai-dashboard" },
            signal: AbortSignal.timeout(LIMITS.timeoutMs)
        });

        if (response.status >= 300 && response.status < 400) {
            throw new Error(`the source redirected (${response.status}); use the final URL`);
        }

        if (!response.ok) {
            throw new Error(`the source answered ${response.status}`);
        }

        let body;

        try {
            body = JSON.parse(await readLimited(response));
        } catch (error) {
            throw error instanceof SyntaxError ? new Error("the source did not answer with JSON") : error;
        }

        result = { ok: true, ...extract(widget, body), fetched_at: new Date(now).toISOString() };

    } catch (error) {

        const message = error.name === "TimeoutError" ? "the source did not answer in time" : error.message;

        /* a failed refresh keeps showing the last good values */
        result = cached && cached.result.ok
            ? { ...cached.result, stale: true, error: message }
            : { ok: false, error: message, fetched_at: new Date(now).toISOString() };
    }

    /* a failure is retried after a minute, not after the whole interval */
    const ttl = result.ok && !result.stale
        ? widget.source.refresh * 1000
        : Math.min(widget.source.refresh, 60) * 1000;

    cache.set(key, { at: now, ttl, result });

    if (cache.size > 200) {
        cache.delete(cache.keys().next().value);
    }

    return result;
}


module.exports = {
    privateAddress,
    pick,
    extract,
    load,
    clearCache: () => cache.clear()
};
