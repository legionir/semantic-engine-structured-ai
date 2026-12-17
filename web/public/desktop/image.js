import { apiFetch } from "../app/auth-transport.js";

export const IMAGE_LIMIT = 1024 * 1024;
const MAX_PIXELS = 4 * 1024 * 1024;
const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];

function validDimensions(width, height) {
    return width >= 1 && height >= 1 && width <= 4096 && height <= 4096 && width * height <= MAX_PIXELS;
}

function pngInfo(bytes) {
    if (bytes.length < 33 || !PNG_SIGNATURE.every((value, i) => bytes[i] === value)) return null;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (view.getUint32(8) !== 13 || view.getUint32(12) !== 0x49484452) return null; // IHDR
    const width = view.getUint32(16);
    const height = view.getUint32(20);
    if (!validDimensions(width, height)) return null;
    let imageData = false;
    for (let offset = 33; offset + 12 <= bytes.length;) {
        const len = view.getUint32(offset);
        const type = view.getUint32(offset + 4);
        const end = offset + len + 12;
        if (end > bytes.length || type === 0x6163544c) return null; // no animated PNGs
        if (type === 0x49444154) imageData = true; // IDAT
        if (type === 0x49454e44) return imageData && len === 0 && end === bytes.length ? { mime: "image/png", width, height } : null;
        offset = end;
    }
    return null;
}

function jpegInfo(bytes) {
    if (bytes.length < 12 || bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes.at(-2) !== 0xff || bytes.at(-1) !== 0xd9) return null;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let i = 2;
    while (i + 4 <= bytes.length) {
        if (bytes[i++] !== 0xff) return null;
        while (bytes[i] === 0xff) i++;
        const marker = bytes[i++];
        if (i + 2 > bytes.length || marker === 0xda || marker === 0x00) return null;
        const size = view.getUint16(i);
        if (size < 2 || i + size > bytes.length) return null;
        if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
            if (size < 8) return null;
            const height = view.getUint16(i + 3);
            const width = view.getUint16(i + 5);
            return validDimensions(width, height) ? { mime: "image/jpeg", width, height } : null;
        }
        i += size;
    }
    return null;
}

async function fetchBytes(projectId, file) {
    const query = new URLSearchParams({ projectId, path: file });
    const response = await apiFetch(`/api/files/download?${query}`, {
        cache: "no-store", credentials: "same-origin", signal: AbortSignal.timeout(8000)
    });
    if (!response.ok || !response.body) throw new Error("Image unavailable");
    const length = response.headers.get("content-length");
    if (length && (!/^\d+$/.test(length) || Number(length) > IMAGE_LIMIT)) {
        await response.body.cancel();
        throw new Error("Image too large");
    }
    const reader = response.body.getReader();
    let count = 0;
    const output = new Uint8Array(IMAGE_LIMIT);
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) return output.subarray(0, count);
            if (count + value.length > IMAGE_LIMIT) {
                await reader.cancel();
                throw new Error("Image too large");
            }
            output.set(value, count);
            count += value.length;
        }
    } finally {
        reader.releaseLock();
    }
}

export async function imagePreview(projectId, row) {
    const bytes = await fetchBytes(projectId, row.path);
    const info = /\.png$/i.test(row.name) ? pngInfo(bytes) : jpegInfo(bytes);
    if (!info) return null;
    let binary = "";
    for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
    return { ...info, src: `data:${info.mime};base64,${btoa(binary)}` };
}
