"use strict";

const defaultMaxBytes = 1_000_000;

/* The shared reader counts bytes and never transforms signed bodies. */
function readBytes(req, { maxBytes = defaultMaxBytes, tooLargeStatus } = {}) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        let size = 0;
        let settled = false;

        const cleanup = () => {
            req.removeListener("data", data);
            req.removeListener("end", end);
            req.removeListener("error", fail);
            req.removeListener("aborted", abort);
            req.removeListener("close", abort);
        };
        const fail = error => {
            if (settled) return;
            settled = true;
            cleanup();
            chunks.length = 0;
            reject(error);
        };
        const abort = () => fail(Object.assign(new Error("request body was aborted"), { status: 400 }));
        const end = () => {
            if (settled) return;
            settled = true;
            cleanup();
            resolve(Buffer.concat(chunks, size));
        };
        const data = value => {
            const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value);
            size += chunk.length;
            if (size > maxBytes) {
                const error = new Error("request body is too large");
                if (tooLargeStatus !== undefined) error.status = tooLargeStatus;
                fail(error);
                req.destroy?.();
                return;
            }
            chunks.push(chunk);
        };

        req.on("end", end);
        req.on("error", fail);
        req.on("aborted", abort);
        req.on("close", abort);
        if (req.destroyed || req.aborted) abort();
        else req.on("data", data);
    });
}

async function readBody(req, options) {
    const body = (await readBytes(req, options)).toString("utf8");
    if (body.trim() === "") return {};
    try {
        return JSON.parse(body);
    } catch {
        throw new Error("request body is not valid JSON");
    }
}

module.exports = { readBody, readBytes };
