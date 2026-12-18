import { filePreviewBytes } from "./file-bytes.js";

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

// Only simple single-frame RIFF WebP. Do not decode extended containers,
// animation, metadata, appended chunks or mismatched sizes.
function webpInfo(bytes) {
    if (bytes.length < 26) return null;
    const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (header.getUint32(0) !== 0x52494646 || header.getUint32(8) !== 0x57454250 || header.getUint32(4, true) + 8 !== bytes.length) return null;
    const chunk = header.getUint32(12);
    const size = header.getUint32(16, true);
    if (20 + size + size % 2 !== bytes.length || (size % 2 && bytes.at(-1) !== 0)) return null;
    let width, height;
    if (chunk === 0x56503820) { // VP8 lossy keyframe
        if (size < 10 || (bytes[20] & 1) !== 0 || bytes[23] !== 0x9d || bytes[24] !== 1 || bytes[25] !== 0x2a) return null;
        width = header.getUint16(26, true);
        height = header.getUint16(28, true);
    } else if (chunk === 0x5650384c) { // VP8L lossless header
        if (size < 5 || bytes[20] !== 0x2f) return null;
        const shape = header.getUint32(21, true);
        if ((shape >>> 29) !== 0) return null;
        width = (shape & 0x3fff) + 1;
        height = ((shape >>> 14) & 0x3fff) + 1;
    } else return null;
    return validDimensions(width, height) ? { mime: "image/webp", width, height } : null;
}

export async function imagePreview(projectId, row, signal) {
    const { bytes, previewSha256 } = await filePreviewBytes(projectId, row, IMAGE_LIMIT, signal);
    const info = /\.webp$/i.test(row.name) ? webpInfo(bytes) : /\.png$/i.test(row.name) ? pngInfo(bytes) : jpegInfo(bytes);
    if (!info) return null;
    let binary = "";
    for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
    return { ...info, previewSha256, src: `data:${info.mime};base64,${btoa(binary)}` };
}
