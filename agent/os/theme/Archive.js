"use strict";

const fs = require("node:fs");
const { allowedFile, limitFor, limits, readFile, validateFiles } = require("./Package");
const { sha256 } = require("./Assets");
const { version, verifyCompiled } = require("./Compiler");
const { describe, inspected, renderPreviewFiles, servePreviewFiles } = require("./Maker");
const { invalid } = require("./Schema");

// Fixed v1 framing: no ZIP, compression, extraction, path rewriting,
// metadata, file types, permissions, or links. All integers are big-endian.
const magic = Buffer.from("AOSTHEME1\n", "ascii");
const headerSize = magic.length + 2;
const entrySize = 6;
const nameLimit = 80;
const maximum = headerSize + limits.files * (entrySize + nameLimit) + limits.bundle;
const malformed = () => invalid("Invalid or noncanonical Agent OS theme file.");
const compare = ([a], [b]) => a < b ? -1 : a > b ? 1 : 0;

function decode(bytes) {
    if (bytes.length < headerSize || !bytes.subarray(0, magic.length).equals(magic)) throw malformed();
    const count = bytes.readUInt16BE(magic.length);
    if (count < 3 || count > limits.files) throw malformed();
    const files = new Map();
    const folded = new Set();
    let offset = headerSize, total = 0, previous = "";
    for (let index = 0; index < count; index++) {
        if (offset + entrySize > bytes.length) throw malformed();
        const nameSize = bytes.readUInt16BE(offset);
        const size = bytes.readUInt32BE(offset + 2);
        offset += entrySize;
        if (nameSize < 1 || nameSize > nameLimit || offset + nameSize + size > bytes.length) throw malformed();
        const name = bytes.toString("latin1", offset, offset + nameSize);
        offset += nameSize;
        const key = name.toLowerCase();
        total += size;
        if (!allowedFile(name) || name <= previous || folded.has(key) || size > limitFor(name) || total > limits.bundle) throw malformed();
        previous = name;
        folded.add(key);
        files.set(name, bytes.subarray(offset, offset + size));
        offset += size;
    }
    if (offset !== bytes.length) throw malformed();
    return files;
}

function encode(files) {
    const header = Buffer.alloc(headerSize);
    magic.copy(header);
    header.writeUInt16BE(files.size, magic.length);
    const parts = [header];
    for (const [name, content] of [...files].sort(compare)) {
        const nameBytes = Buffer.from(name, "ascii");
        const entry = Buffer.alloc(entrySize);
        entry.writeUInt16BE(nameBytes.length);
        entry.writeUInt32BE(content.length, 2);
        parts.push(entry, nameBytes, content);
    }
    return Buffer.concat(parts);
}

function inspectFile(file) {
    const bytes = readFile(file, maximum);
    const theme = validateFiles(decode(bytes));
    const artifact = verifyCompiled(theme);
    return { theme, artifact, fileDigest: sha256(bytes), byteLength: bytes.length };
}

function describeFile(loaded, showNotices = false) {
    const notices = [...loaded.theme.files].filter(([name]) => name.startsWith("LICENSES/"));
    return { ...describe(loaded), fileDigest: loaded.fileDigest, byteLength: loaded.byteLength, containerVersion: 1,
        compilerVersion: version, themeContract: loaded.theme.manifest.themeContract,
        notices: notices.map(([name, bytes]) => showNotices ? { name, text: new TextDecoder("utf-8").decode(bytes) } : name) };
}

function packFile(directory, output) {
    const loaded = inspected(directory);
    const bytes = encode(loaded.theme.files);
    fs.writeFileSync(output, bytes, { flag: "wx", mode: 0o600, flush: true });
    return describeFile({ ...loaded, fileDigest: sha256(bytes), byteLength: bytes.length });
}

function previewFile(file) {
    const loaded = inspectFile(file);
    return { details: describeFile(loaded), server: servePreviewFiles(renderPreviewFiles(loaded.artifact)) };
}

module.exports = { inspectFile, describeFile, packFile, previewFile };
