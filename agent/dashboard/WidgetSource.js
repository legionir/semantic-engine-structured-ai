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
const http = require("http");
const https = require("https");
const { addAbortListener } = require("events");

/* one source answer: at most 1 MB, within 10 seconds */
const LIMITS = Object.freeze({ bytes: 1024 * 1024, timeoutMs: 10000 });

const cache = new Map();


const reserved = new net.BlockList();
for (const [address, prefix] of [
    ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8],
    ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24],
    ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24],
    ["203.0.113.0", 24], ["224.0.0.0", 3]
]) reserved.addSubnet(address, prefix, "ipv4");

const globalV6 = new net.BlockList();
globalV6.addSubnet("2000::", 3, "ipv6");
for (const [address, prefix] of [["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20]]) {
    reserved.addSubnet(address, prefix, "ipv6");
}

function publicAddress(address) {
    if (net.isIPv4(address)) return !reserved.check(address, "ipv4");
    /* Default IPv6 policy only permits global unicast, not mapped or translated forms. */
    return net.isIPv6(address) && globalV6.check(address, "ipv6") && !reserved.check(address, "ipv6");
}

async function approvedAddress(url, { allowPrivate, lookup, signal }) {
    const host = url.hostname.replace(/^\[|\]$/g, "");
    const ip = net.isIP(host);
    if (ip) {
        if (allowPrivate || publicAddress(host)) return { address: host, family: ip };
    } else {
        const addresses = await new Promise((resolve, reject) => {
            const subscription = addAbortListener(signal, () => reject(signal.reason));
            Promise.resolve().then(() => lookup(host, { all: true, verbatim: true })).then(resolve, reject)
                .finally(() => subscription[Symbol.dispose]());
        });
        if (addresses.length && addresses.every(({ address, family }) =>
            net.isIP(address) && family === net.isIP(address) && (allowPrivate || publicAddress(address)))) {
            return addresses[0];
        }
    }
    throw new Error(`${host} is not an allowed address; check DASHBOARD_PRIVATE_SOURCES`);
}

function pinnedLookup({ address, family }) {
    return (_host, options, callback) => {
        if (options.all) callback(null, [{ address, family }]);
        else callback(null, address, family);
    };
}

function requestResponse(url, address, signal) {
    const transport = url.protocol === "https:" ? https : http;
    return new Promise((resolve, reject) => {
        /* Only the socket address changes. The original URL supplies Host and TLS identity. */
        const request = transport.get(url, {
            agent: false,
            lookup: pinnedLookup(address),
            headers: { accept: "application/json", "user-agent": "structured-ai-dashboard" },
            rejectUnauthorized: true,
            signal
        }, resolve);
        request.on("error", reject);
    });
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

    const declared = Number(response.headers["content-length"]);
    if (Number.isFinite(declared) && declared > LIMITS.bytes) {
        throw new Error("the source answered with more than 1 MB");
    }

    const chunks = [];
    let size = 0;
    for await (const chunk of response) {
        size += chunk.length;
        if (size > LIMITS.bytes) throw new Error("the source answered with more than 1 MB");
        chunks.push(chunk);
    }

    return Buffer.concat(chunks).toString("utf8");
}


async function load(widget, options = {}) {

    if (!widget.source) {
        return { ok: true, values: [], fetched_at: null };
    }

    const allowPrivate = options.allowPrivate === true;
    const key = JSON.stringify([allowPrivate, widget.id, widget.source.url, widget.display, widget.limit, widget.fields, widget.items]);
    const now = Date.now();
    const signal = AbortSignal.timeout(LIMITS.timeoutMs);
    let cached;
    let result;
    let response;
    let address;

    try {
        const url = new URL(widget.source.url);
        if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
            throw new Error("the source requires an HTTP(S) URL without credentials");
        }
        address = await approvedAddress(url, { allowPrivate, lookup: options.lookup || dns.promises.lookup, signal });
        signal.throwIfAborted();
        const candidate = cache.get(key);
        if (candidate?.address === address.address) cached = candidate;
        if (!options.force && cached && now - cached.at < cached.ttl) return cached.result;
        response = await (options.request || requestResponse)(url, address, signal);
        if (response.statusCode >= 300 && response.statusCode < 400) {
            throw new Error(`the source redirected (${response.statusCode}); use the final URL`);
        }
        if (!(response.statusCode >= 200 && response.statusCode < 300)) {
            throw new Error(`the source answered ${response.statusCode}`);
        }

        let body;

        try {
            body = JSON.parse(await readLimited(response));
        } catch (error) {
            throw error instanceof SyntaxError ? new Error("the source did not answer with JSON") : error;
        }

        result = { ok: true, ...extract(widget, body), fetched_at: new Date(now).toISOString() };

    } catch (error) {

        const message = signal.aborted ? "the source did not answer in time" : error.message;

        /* a failed refresh keeps showing the last good values */
        result = cached && cached.result.ok
            ? { ...cached.result, stale: true, error: message }
            : { ok: false, error: message, fetched_at: new Date(now).toISOString() };
    } finally {
        response?.destroy();
    }

    /* a failure is retried after a minute, not after the whole interval */
    const ttl = result.ok && !result.stale
        ? widget.source.refresh * 1000
        : Math.min(widget.source.refresh, 60) * 1000;

    if (address) cache.set(key, { at: now, ttl, result, address: address.address });
    else cache.delete(key);

    if (cache.size > 200) {
        cache.delete(cache.keys().next().value);
    }

    return result;
}


module.exports = {
    pick,
    extract,
    load,
    publicAddress,
    pinnedLookup
};
