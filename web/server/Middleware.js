"use strict";

const crypto = require("crypto");
const net = require("net");
const { ConsoleAuth: { tokenMatches } } = require("../../agent");

const CONSOLE_COOKIE = "structured_ai_console";


function newConsoleToken() {
    return crypto.randomBytes(24).toString("base64url");
}


/* P0-4: a malformed %-escape in a cookie must not throw out of auth. */
function decodeCookie(value) {

    try {
        return decodeURIComponent(value);
    } catch {
        return value;
    }
}


function parseCookies(header) {

    return String(header || "")
        .split(";")
        .map(part => part.trim().split("="))
        .filter(parts => parts.length >= 2)
        .reduce((cookies, [key, ...value]) => {
            cookies[key] = decodeCookie(value.join("="));
            return cookies;
        }, {});
}


function requestHeaderToken(req) {

    const authorization =
        typeof req.headers.authorization === "string"
            ? /^Bearer\s+(.+)$/i.exec(req.headers.authorization)?.[1]
            : null;

    return (
        authorization ||
        (typeof req.headers["x-console-token"] === "string"
            ? req.headers["x-console-token"]
            : null) ||
        null
    );
}


function requestQueryToken(req, url) {
    return ["GET", "HEAD"].includes(String(req.method || "GET").toUpperCase())
        ? url.searchParams.get("token")
        : null;
}


function requestToken(req, url) {
    return requestHeaderToken(req) || requestQueryToken(req, url);
}


function requestPasswordSession(req, url) {
    return requestBrowserSession(req, url, "structured_ai_console_password");
}


function requestBrowserSession(req, url, cookieName = CONSOLE_COOKIE) {

    const cookie = parseCookies(req?.headers?.cookie)[cookieName];

    if (typeof cookie === "string" && cookie.length > 0) {
        return cookie;
    }

    const header =
        typeof req?.headers?.["x-console-session"] === "string"
            ? req.headers["x-console-session"].trim()
            : "";

    if (header) {
        return header;
    }

    /* EventSource and download links cannot send a header, so a GET may
       carry the session in the address; a write never does, so an address
       that ends up in a log cannot be replayed to change anything */
    const method = String(req?.method || "GET").toUpperCase();

    if (method !== "GET" && method !== "HEAD") {
        return null;
    }

    const query = url?.searchParams?.get?.("session");

    return typeof query === "string" && query.length > 0 ? query : null;
}


function normalizeIp(value) {

    const trimmed = String(value || "").trim().toLowerCase();

    if (!trimmed) {
        return "";
    }

    const mapped = trimmed.startsWith("::ffff:") ? trimmed.slice(7) : "";
    return net.isIPv4(mapped) ? mapped : trimmed;
}


function parseTrustedProxies(setting) {

    return new Set(
        String(setting || "")
            .split(/[\s,]+/)
            .map(normalizeIp)
            .filter(Boolean)
    );
}


function isTrustedProxy(req, trustedProxiesSetting) {

    const trusted = parseTrustedProxies(trustedProxiesSetting);

    if (trusted.size === 0) {
        return false;
    }

    const remote = normalizeIp(req?.socket?.remoteAddress);

    return remote !== "" && trusted.has(remote);
}


/*
| Walk the chain from the socket toward the client. Only a configured
| proxy can vouch for the preceding hop; stop at the first untrusted or
| invalid hop instead of accepting values further left.
*/
function clientIpOf(req, trustedProxiesSetting) {

    const trusted = parseTrustedProxies(trustedProxiesSetting);
    let address = normalizeIp(req?.socket?.remoteAddress) || "unknown";
    if (!trusted.has(address)) return address;

    const chain = String(req?.headers?.["x-forwarded-for"] || "").split(",");
    for (let index = chain.length - 1; index >= 0; index--) {
        const upstream = normalizeIp(chain[index]);
        if (!net.isIP(upstream)) break;
        address = upstream;
        if (!trusted.has(address)) break;
    }
    return address;
}


function isValidHostHeader(value) {

    const trimmed = String(value || "").trim();

    if (!trimmed) {
        return false;
    }

    return /^(?:[a-z0-9.-]+|\[[0-9a-f:.]+\])(?::\d{1,5})?$/i.test(trimmed);
}


function sameOrigin(origin, host, forwardedHost = null) {

    if (!origin) {
        return true;
    }

    try {
        const parsed = new URL(origin);

        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
            return false;
        }

        const candidates = [];

        if (isValidHostHeader(host)) {
            candidates.push(String(host).trim().toLowerCase());
        }

        for (const part of String(forwardedHost || "").split(",")) {
            const candidate = part.trim().toLowerCase();
            if (isValidHostHeader(candidate)) {
                candidates.push(candidate);
            }
        }

        return candidates.includes(parsed.host.toLowerCase());
    } catch {
        return false;
    }
}


/*
| Plan S8: a write that only a cookie authenticates and that has no Origin
| header is accepted only when the browser says it came from this site
| (Sec-Fetch-Site: same-origin). Header credentials (Bearer,
| x-console-token, x-console-session) are not sent by a browser on its own,
| so such requests are exempt.
*/
function cookieWriteWithoutOrigin(req) {

    const method = String(req.method || "GET").toUpperCase();
    const headers = req.headers || {};

    if (["GET", "HEAD", "OPTIONS"].includes(method) || headers.origin) {
        return false;
    }

    if (headers.authorization || headers["x-console-token"] || headers["x-console-session"]) {
        return false;
    }

    if (!headers.cookie) {
        return false;
    }

    return String(headers["sec-fetch-site"] || "").toLowerCase() !== "same-origin";
}


class RateLimiter {

    constructor({ limit = 120, windowMs = 60_000, maxKeys = 10_000, keyFor = null } = {}) {
        this.limit = limit;
        this.windowMs = windowMs;
        this.maxKeys = maxKeys;
        this.keyFor = typeof keyFor === "function" ? keyFor : null;
        this.windows = new Map();
    }


    keyOf(req) {

        if (this.keyFor) {
            return this.keyFor(req);
        }

        return req.socket?.remoteAddress || "unknown";
    }


    /*
    | Overflow never clears the Map: that would reset every protected
    | account's window at once. Expired windows go first; while still over
    | the cap the least-precise active window is dropped — the lowest count
    | (oldest first), i.e. a fresh one. A key that has already burned
    | attempts toward its limit is the state a brute-force run must not
    | get back, so a flood of throwaway keys only churns its own windows.
    */
    evictForSpace(now) {

        for (const [key, window] of this.windows) {
            if (now >= window.resetAt) {
                this.windows.delete(key);
            }
        }

        while (this.windows.size > this.maxKeys) {

            let victim = null;
            let victimCount = Infinity;

            for (const [key, window] of this.windows) {
                if (window.count < victimCount) {
                    victim = key;
                    victimCount = window.count;
                }
            }

            if (victim === null) {
                break;
            }

            this.windows.delete(victim);
        }
    }


    allow(req) {

        const key = this.keyOf(req);
        const now = Date.now();
        const current = this.windows.get(key);

        if (current && now >= current.resetAt) {
            this.windows.delete(key);
        }

        const live = this.windows.get(key);

        if (!live) {

            this.windows.set(key, {
                count: 1,
                resetAt: now + this.windowMs
            });

            if (this.windows.size > this.maxKeys) {
                this.evictForSpace(now);
            }

            return true;
        }

        /* LRU touch: the most recently used key is the last evicted */
        this.windows.delete(key);
        this.windows.set(key, live);

        live.count++;
        return live.count <= this.limit;
    }


    /* S2-4 / B4: how long a refused client waits for its window to reset
       (the 429's Retry-After), in milliseconds; 0 when it is not limited */
    retryAfterMs(req, now = Date.now()) {

        const live = this.windows.get(this.keyOf(req));

        return live && live.count > this.limit ? Math.max(0, live.resetAt - now) : 0;
    }
}


function authenticate({ req, url, consoleToken, consoleAuth }) {

    const suppliedToken = requestToken(req, url);
    const claims = consoleAuth.resolve(suppliedToken, consoleToken);

    return {
        suppliedToken,
        claims,
        authenticated: Boolean(claims)
    };
}


/*
| The three control-plane limiters, keyed per real client: behind a trusted
| proxy the forwarded first hop is the client, so two clients behind one
| proxy never share — never reset — each other's window. `trustedProxies`
| is the live TRUSTED_PROXIES setting (a getter), read per request.
*/
function createRateLimiters(apiLimit, trustedProxies) {

    const keyFor = req => clientIpOf(
        req,
        typeof trustedProxies === "function" ? trustedProxies() : trustedProxies
    );
    const limit = Number.isInteger(apiLimit) && apiLimit > 0 ? apiLimit : 120;

    return {
        api: new RateLimiter({ limit, windowMs: 60_000, keyFor }),
        login: new RateLimiter({ limit: 5, windowMs: 60_000, keyFor }),
        terminal: new RateLimiter({ limit: 6000, windowMs: 60_000, keyFor })
    };
}


module.exports = {
    CONSOLE_COOKIE,
    newConsoleToken,
    tokenMatches,
    requestToken,
    requestHeaderToken,
    requestQueryToken,
    requestBrowserSession,
    requestPasswordSession,
    isTrustedProxy,
    clientIpOf,
    sameOrigin,
    cookieWriteWithoutOrigin,
    RateLimiter,
    createRateLimiters,
    authenticate
};
