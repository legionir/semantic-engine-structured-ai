import { filePreviewBytes } from "./file-bytes.js";

export const VIDEO_LIMIT = 4 * 1024 * 1024;
const WIDTH = 1280, HEIGHT = 720;

function vint(bytes, start, end, size) {
    const first = bytes[start];
    if (!first) throw new Error("Invalid EBML integer");
    let flag = 0x80, length = 1;
    while (!(first & flag)) { flag >>= 1; length++; }
    if (length > (size ? 8 : 4) || start + length > end) throw new Error("Invalid EBML integer");
    let number = size ? first & (flag - 1) : first;
    for (let i = 1; i < length; i++) number = number * 256 + bytes[start + i];
    if (!Number.isSafeInteger(number) || (size && number === 2 ** (7 * length) - 1)) throw new Error("Unknown or incomplete EBML element");
    return { number, next: start + length };
}

function elements(bytes, start, end) {
    const result = [];
    while (start < end) {
        const id = vint(bytes, start, end, false);
        const size = vint(bytes, id.next, end, true);
        const stop = size.next + size.number;
        if (stop > end || result.length >= 512) throw new Error("Invalid EBML element bounds");
        result.push({ id: id.number, start: size.next, end: stop });
        start = stop;
    }
    return result;
}

function only(items, id) {
    const found = items.filter(item => item.id === id);
    return found.length === 1 ? found[0] : null;
}

function matches(bytes, item, value) {
    return item && item.end - item.start === value.length && [...value].every((char, index) => bytes[item.start + index] === char.charCodeAt(0));
}

function uint(bytes, item) {
    if (!item || item.end === item.start || item.end - item.start > 4) return 0;
    let result = 0;
    for (let i = item.start; i < item.end; i++) result = result * 256 + bytes[i];
    return result;
}

export function webmInfo(bytes) {
    if (bytes.length > VIDEO_LIMIT) return null;
    try {
        const top = elements(bytes, 0, bytes.length);
        const header = only(top, 0x1a45dfa3);
        const segment = only(top, 0x18538067);
        if (top.length !== 2 || top[0] !== header || !segment || !matches(bytes, only(elements(bytes, header.start, header.end), 0x4282), "webm")) return null;
        const children = elements(bytes, segment.start, segment.end);
        const tracks = only(children, 0x1654ae6b);
        if (!tracks || !children.some(row => row.id === 0x1f43b675) || children.some(row => row.id === 0x1941a469 || row.id === 0x1043a770)) return null;
        const entries = elements(bytes, tracks.start, tracks.end);
        if (entries.length !== 1 || entries[0].id !== 0xae) return null;
        const entry = elements(bytes, entries[0].start, entries[0].end);
        const video = only(entry, 0xe0);
        if (uint(bytes, only(entry, 0x83)) !== 1 || !matches(bytes, only(entry, 0x86), "V_VP8") || !video || entry.some(row => row.id === 0x6d80)) return null;
        const picture = elements(bytes, video.start, video.end);
        const width = uint(bytes, only(picture, 0xb0)), height = uint(bytes, only(picture, 0xba));
        return width >= 1 && width <= WIDTH && height >= 1 && height <= HEIGHT ? { width, height } : null;
    } catch {
        return null;
    }
}

export async function videoPreview(projectId, row, signal) {
    const { bytes, previewSha256 } = await filePreviewBytes(projectId, row, VIDEO_LIMIT, signal);
    const info = webmInfo(bytes);
    return info && { ...info, previewSha256, blob: new Blob([bytes], { type: "video/webm" }) };
}
