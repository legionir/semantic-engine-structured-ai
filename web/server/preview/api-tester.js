"use strict";

/*
|--------------------------------------------------------------------------
| Preview: the API test panel's request
|--------------------------------------------------------------------------
|
| Sends one request to an app on a local port and reports what came back:
| status, headers, the body (cut at LIMITS.responseBytes) and the time it
| took. The browser cannot call a local port itself, so the console does
| it for the operator, on the same loopback target the preview uses.
|--------------------------------------------------------------------------
*/

const http = require("http");

const LIMITS = Object.freeze({ requestBytes: 1_000_000, responseBytes: 512_000, headers: 50, pathLength: 4000, timeoutMs: 30_000 });

const METHODS = Object.freeze(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]);
const TOKEN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;


function fail(status, message) {
    return Object.assign(new Error(message), { status });
}


/* [{name, value}] or {name: value} → [[name, value]] */
function normalizeHeaders(input) {

    const pairs = Array.isArray(input)
        ? input.map(item => [item?.name, item?.value])
        : Object.entries(input && typeof input === "object" ? input : {});

    const cleaned = pairs
        .map(([name, value]) => [String(name ?? "").trim(), String(value ?? "")])
        .filter(([name]) => name !== "");

    if (cleaned.length > LIMITS.headers) throw fail(400, `at most ${LIMITS.headers} headers`);

    for (const [name, value] of cleaned) {
        if (!TOKEN.test(name)) throw fail(400, `"${name}" is not a valid header name`);
        if (/[\r\n\0]/.test(value)) throw fail(400, `the value of ${name} has a line break`);
    }

    return cleaned;
}


function validate(input) {

    const method = String(input.method || "GET").toUpperCase();
    const path = String(input.path || "/");
    const body = input.body === undefined || input.body === null ? "" : String(input.body);

    if (!METHODS.includes(method)) throw fail(400, `method must be one of ${METHODS.join(", ")}`);
    if (!path.startsWith("/") || path.startsWith("//")) throw fail(400, "path must start with a single /");
    if (path.length > LIMITS.pathLength || /[\s\0]/.test(path)) throw fail(400, "path is too long or has spaces");
    if (Buffer.byteLength(body) > LIMITS.requestBytes) throw fail(413, `the body is at most ${LIMITS.requestBytes} bytes`);

    return { method, path, body, headers: normalizeHeaders(input.headers) };
}


/* target(port) → loopback host or null (proxy.js) */
async function send(port, input, { target, now = () => Date.now() }) {

    const request = validate(input || {});
    const host = await target(port);

    if (!host) throw fail(502, `nothing is answering on port ${port}`);

    const headers = {};

    for (const [name, value] of request.headers) headers[name.toLowerCase()] = value;

    if (!headers.host) headers.host = `localhost:${port}`;
    if (request.body && !headers["content-length"]) headers["content-length"] = String(Buffer.byteLength(request.body));

    const started = now();

    return new Promise((resolve, reject) => {

        const outgoing = http.request({ host, port, method: request.method, path: request.path, headers, timeout: LIMITS.timeoutMs }, reply => {

            const chunks = [];
            let size = 0;
            let kept = 0;

            reply.on("data", chunk => {
                size += chunk.length;
                if (kept < LIMITS.responseBytes) {
                    const part = chunk.subarray(0, LIMITS.responseBytes - kept);
                    chunks.push(part);
                    kept += part.length;
                }
            });

            reply.on("end", () => {

                const bytes = Buffer.concat(chunks);
                const type = String(reply.headers["content-type"] || "");
                const binary = /^(image|audio|video|font)\/|octet-stream|zip|pdf/i.test(type) || bytes.includes(0);

                resolve({
                    status: reply.statusCode,
                    status_text: reply.statusMessage || "",
                    headers: Object.entries(reply.headers).map(([name, value]) => ({ name, value: [].concat(value).join(", ") })),
                    body: binary ? null : bytes.toString("utf8"),
                    binary,
                    size,
                    truncated: size > kept,
                    duration_ms: now() - started
                });
            });

            reply.on("error", error => reject(fail(502, error.message)));
        });

        outgoing.on("timeout", () => outgoing.destroy(fail(504, `no answer within ${LIMITS.timeoutMs / 1000} s`)));
        outgoing.on("error", error => reject(error.status ? error : fail(502, error.message)));
        outgoing.end(request.body || undefined);
    });
}


module.exports = { LIMITS, METHODS, normalizeHeaders, send, validate };
