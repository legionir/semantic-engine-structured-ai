/*
|--------------------------------------------------------------------------
| Home page: requests and shared helpers
|--------------------------------------------------------------------------
*/

import { apiFetch } from "../app/auth-transport.js";
import { h } from "../vendor/preact.module.js";
import htm from "../vendor/htm.module.js";

export const html = htm.bind(h);


/* JSON in, JSON out; a failed request throws with the server's message */
export async function api(path, { method = "GET", body } = {}) {

    const response = await apiFetch(path, {
        method,
        cache: "no-store",
        credentials: "same-origin",
        headers: body === undefined ? {} : { "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body)
    });

    const payload = await response.json().catch(() => ({}));

    if (!response.ok) {
        throw Object.assign(new Error(payload.error || `${response.status} ${response.statusText}`), { status: response.status });
    }

    return payload;
}


export function storageGet(key) {

    try {
        return globalThis.localStorage?.getItem(key) ?? null;
    } catch {
        return null;
    }
}


export function storageSet(key, value) {

    try {
        if (value === null || value === undefined) globalThis.localStorage?.removeItem(key);
        else globalThis.localStorage?.setItem(key, value);
    } catch {
        /* private mode */
    }
}


export { formatBytes as bytes } from "../ui/format.js";
