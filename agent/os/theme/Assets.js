"use strict";

const { createHash } = require("node:crypto");
const { inflateSync } = require("node:zlib");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { invalid } = require("./Schema");

const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");
const signature = Buffer.from("89504e470d0a1a0a", "hex");
const crcTable = Array.from({ length: 256 }, (_, i) => {
    let c = i;
    for (let j = 0; j < 8; j++) c = (c & 1) ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c;
});
function crc32(data) {
    let c = 0xffffffff;
    for (const byte of data) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
}

// Static, metadata-free RGB/RGBA PNG only. Decode within the pixel budget.
function png(bytes) {
    const fail = () => invalid("Invalid PNG; use a metadata-free, non-interlaced 8-bit RGB or RGBA PNG.");
    if (!bytes.subarray(0, 8).equals(signature)) throw fail();
    let offset = 8, width = 0, height = 0, channels = 0, ended = false;
    const packed = [];
    while (offset + 12 <= bytes.length && !ended) {
        const n = bytes.readUInt32BE(offset);
        const end = offset + 8 + n;
        if (end + 4 > bytes.length || crc32(bytes.subarray(offset + 4, end)) !== bytes.readUInt32BE(end)) throw fail();
        const type = bytes.toString("latin1", offset + 4, offset + 8);
        const data = bytes.subarray(offset + 8, end);
        if (offset === 8 && type === "IHDR" && n === 13) {
            width = data.readUInt32BE(0);
            height = data.readUInt32BE(4);
            channels = data[9] === 2 ? 3 : data[9] === 6 ? 4 : 0;
            if (!width || !height || width > 4096 || height > 4096 || width * height > 8_000_000 ||
                !channels || data[8] !== 8 || data[10] || data[11] || data[12]) throw fail();
        } else if (width && type === "IDAT" && packed.length < 1024) packed.push(data);
        else if (packed.length && type === "IEND" && n === 0) ended = true;
        else throw fail();
        offset = end + 4;
    }
    if (!ended || offset !== bytes.length) throw fail();
    const row = 1 + width * channels;
    const compressed = Buffer.concat(packed);
    let decoded;
    try { decoded = inflateSync(compressed, { maxOutputLength: row * height, info: true }); }
    catch { throw fail(); }
    if (decoded.buffer.length !== row * height || decoded.engine.bytesWritten !== compressed.length) throw fail();
    for (let y = 0; y < height; y++) if (decoded.buffer[y * row] > 4) throw fail();
    return { width, height };
}

function woff2(bytes, sanitize) {
    if (bytes.length < 49 || bytes.toString("latin1", 0, 4) !== "wOF2" ||
        ![0x00010000, 0x4f54544f].includes(bytes.readUInt32BE(4)) || bytes.readUInt32BE(8) !== bytes.length ||
        !bytes.readUInt16BE(12) || bytes.readUInt16BE(12) > 64 || bytes.readUInt16BE(14) !== 0 ||
        bytes.readUInt32BE(16) > 8 * 1024 * 1024 || bytes.readUInt32BE(20) > bytes.length - 48 ||
        bytes.subarray(28, 48).some(value => value)) throw invalid("Invalid or unsupported WOFF2 font.");
    if (!sanitize) return;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-os-font-"));
    try {
        const input = path.join(dir, "input.woff2");
        fs.writeFileSync(input, bytes, { mode: 0o600 });
        execFileSync("ots-sanitize", [input, path.join(dir, "checked.otf")], { timeout: 3000, stdio: "ignore" });
    } catch (error) {
        if (error.code === "ENOENT") throw invalid("WOFF2 requires the operator-installed ots-sanitize command.");
        throw invalid("OpenType Sanitizer rejected the WOFF2 font.");
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

function checkAsset(entry, bytes, sanitizeFonts = true) {
    if (bytes.length !== entry.bytes || sha256(bytes) !== entry.sha256) throw invalid(`Asset content changed: ${entry.id}`);
    if (entry.mediaType === "image/png" && entry.path.endsWith(".png")) return png(bytes);
    if (entry.mediaType === "font/woff2" && entry.path.endsWith(".woff2")) return woff2(bytes, sanitizeFonts);
    throw invalid(`Asset extension and media type must agree: ${entry.id}`);
}

module.exports = { sha256, checkAsset };
