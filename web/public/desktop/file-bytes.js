import { apiFetch } from "../app/auth-transport.js";

// Use the existing project file download and its authorization. A directory
// listing size is only a hint; stop the stream independently if it grows.
export async function fileBytes(projectId, file, limit, cancel) {
    const query = new URLSearchParams({ projectId, path: file });
    const timeout = AbortSignal.timeout(8000);
    const response = await apiFetch(`/api/files/download?${query}`, {
        cache: "no-store", credentials: "same-origin", redirect: "error",
        signal: cancel ? AbortSignal.any([timeout, cancel]) : timeout
    });
    if (!response.ok || !response.body) throw new Error("File unavailable");
    if (response.headers.get("content-type") !== "application/octet-stream") {
        await response.body.cancel();
        throw new Error("Unexpected file response");
    }
    const length = response.headers.get("content-length");
    if (length !== null && (!/^\d+$/.test(length) || Number(length) > limit)) {
        await response.body.cancel();
        throw new Error("File too large");
    }
    const reader = response.body.getReader();
    let count = 0;
    const output = new Uint8Array(limit);
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) return output.subarray(0, count);
            if (count + value.length > limit) {
                await reader.cancel();
                throw new Error("File too large");
            }
            output.set(value, count);
            count += value.length;
        }
    } finally {
        reader.releaseLock();
    }
}
