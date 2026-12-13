"use strict";

/*
|--------------------------------------------------------------------------
| Archive extraction for the console file manager
|--------------------------------------------------------------------------
|
| .zip (stored and deflated entries), .tar, .tar.gz / .tgz and a single
| gzipped file (.gz), with Node's own zlib — no external tool, so it works
| the same on every host.
|
| The archive is streamed, never read whole. Everything lands in a fresh
| destination the caller created, and an entry name is only ever joined
| below it: absolute names, `..` segments and drive letters are refused
| (zip slip), and links, devices and other special entries are skipped,
| so nothing can point or write outside the destination. The entry count
| and the bytes written are capped (a zip bomb stops at the cap), and an
| encrypted or ZIP64 archive is refused with a readable message.
|--------------------------------------------------------------------------
*/

const core = require("../../../agent");
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const { pipeline } = require("stream/promises");
const { Readable, Transform } = require("stream");
const BestEffort = core.BestEffort;
const MAX_ARCHIVE_METADATA_BYTES = 16 * 1024 * 1024;
const MAX_TAR_RECORD_BYTES = 1024 * 1024;


function failure(status, message) {
    return Object.assign(new Error(message), { status });
}


/* which kind of archive a name is, or null */
function archiveKind(name) {
    const lower = String(name || "").toLowerCase();
    if (lower.endsWith(".zip")) return "zip";
    if (lower.endsWith(".tar.gz") || lower.endsWith(".tgz")) return "tgz";
    if (lower.endsWith(".tar")) return "tar";
    if (lower.endsWith(".gz")) return "gz";
    return null;
}


/* the name without its archive extension: where it is extracted to */
function archiveStem(name) {
    const base = path.basename(String(name || "archive"));
    const stem = base.replace(/(\.tar\.gz|\.tgz|\.tar|\.zip|\.gz)$/i, "");
    return stem === "" || stem === base ? `${base}-extracted` : stem;
}


/* a safe relative path below the destination, or null to skip the entry */
function safeEntryPath(name) {
    const text = String(name || "").replace(/\\/g, "/");
    if (text.includes("\0")) return null;
    if (text.startsWith("/") || /^[A-Za-z]:/.test(text)) {
        throw failure(400, `The archive holds an absolute path and was not extracted: ${text.slice(0, 200)}`);
    }
    const parts = text.split("/").filter(part => part !== "" && part !== ".");
    if (parts.includes("..")) {
        throw failure(400, `The archive holds a path that leaves its folder and was not extracted: ${text.slice(0, 200)}`);
    }
    if (parts.length === 0 || parts[0] === "__MACOSX") return null;
    return parts.join("/");
}


class Extraction {

    constructor(destination, { maxBytes, maxEntries }) {
        this.destination = destination;
        this.maxBytes = maxBytes;
        this.maxEntries = maxEntries;
        this.bytes = 0;
        this.entries = 0;
        this.files = 0;
        this.folders = 0;
    }

    target(name) {
        const relative = safeEntryPath(name);
        if (relative === null) return null;
        if (++this.entries > this.maxEntries) {
            throw failure(413, `The archive holds more than ${this.maxEntries} entries.`);
        }
        const full = path.join(this.destination, ...relative.split("/"));
        if (!full.startsWith(this.destination + path.sep)) return null;
        return full;
    }

    async folder(name) {
        const full = this.target(name);
        if (!full) return;
        await fs.promises.mkdir(full, { recursive: true });
        this.folders++;
    }

    /* counts every byte written against the cap */
    counter() {
        return new Transform({
            transform: (chunk, encoding, done) => {
                this.bytes += chunk.length;
                if (this.bytes > this.maxBytes) {
                    done(failure(413, `The archive expands to more than ${this.maxBytes} bytes.`));
                    return;
                }
                done(null, chunk);
            }
        });
    }

    async file(name, streams, mode = 0o644) {
        let full;
        try {
            full = this.target(name);
        } catch (error) {
            /* a refused name: its source is closed now (Windows keeps an open file locked) */
            for (const stream of streams) if (typeof stream.destroy === "function") stream.destroy();
            throw error;
        }
        if (!full) {
            /* drain what the caller would have written */
            await pipeline(...streams, this.counter(), new Transform({ transform: (chunk, encoding, done) => done() }));
            return;
        }
        await fs.promises.mkdir(path.dirname(full), { recursive: true });
        await pipeline(...streams, this.counter(), fs.createWriteStream(full, { flags: "wx", mode }));
        this.files++;
    }
}


/* --------------------------------------------------------------- zip */

async function readAt(handle, position, length) {
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await handle.read(buffer, 0, length, position);
    return buffer.subarray(0, bytesRead);
}


async function extractZip(archive, extraction) {

    const handle = await fs.promises.open(archive, "r");

    try {
        const { size } = await handle.stat();
        const tailLength = Math.min(size, 65557);
        const tail = await readAt(handle, size - tailLength, tailLength);
        let end = -1;
        for (let at = tail.length - 22; at >= 0; at--) {
            if (tail.readUInt32LE(at) === 0x06054b50) { end = at; break; }
        }
        if (end === -1) throw failure(400, "Not a zip archive (no central directory).");

        const count = tail.readUInt16LE(end + 10);
        const directorySize = tail.readUInt32LE(end + 12);
        const directoryOffset = tail.readUInt32LE(end + 16);
        if (count === 0xffff || directorySize === 0xffffffff || directoryOffset === 0xffffffff) {
            throw failure(400, "ZIP64 archives are not supported; extract it in the terminal (unzip).");
        }
        if (count > extraction.maxEntries || directorySize > MAX_ARCHIVE_METADATA_BYTES) {
            throw failure(413, "The zip archive exceeds the entry or metadata limit.");
        }
        if (directoryOffset + directorySize > size - tailLength + end) throw failure(400, "The zip archive is damaged.");

        const directory = await readAt(handle, directoryOffset, directorySize);
        let at = 0;

        for (let index = 0; index < count; index++) {

            if (at + 46 > directory.length || directory.readUInt32LE(at) !== 0x02014b50) {
                throw failure(400, "The zip archive is damaged.");
            }

            const flags = directory.readUInt16LE(at + 8);
            const method = directory.readUInt16LE(at + 10);
            const compressed = directory.readUInt32LE(at + 20);
            const nameLength = directory.readUInt16LE(at + 28);
            const extraLength = directory.readUInt16LE(at + 30);
            const commentLength = directory.readUInt16LE(at + 32);
            const attributes = directory.readUInt32LE(at + 38);
            const localOffset = directory.readUInt32LE(at + 42);
            const name = directory.subarray(at + 46, at + 46 + nameLength).toString(flags & 0x800 ? "utf8" : "latin1");
            at += 46 + nameLength + extraLength + commentLength;

            if (flags & 0x1) throw failure(400, "Encrypted zip archives are not supported.");

            const unixType = (attributes >>> 16) & 0o170000;
            const unixMode = (attributes >>> 16) & 0o777;

            if (name.endsWith("/") || name.endsWith("\\") || unixType === 0o040000) {
                await extraction.folder(name);
                continue;
            }
            if (unixType !== 0 && unixType !== 0o100000) continue; /* a link or a device */
            if (method !== 0 && method !== 8) {
                throw failure(400, `The zip entry ${name.slice(0, 200)} uses a compression this server does not read.`);
            }

            const local = await readAt(handle, localOffset, 30);
            if (local.length < 30 || local.readUInt32LE(0) !== 0x04034b50) throw failure(400, "The zip archive is damaged.");
            const start = localOffset + 30 + local.readUInt16LE(26) + local.readUInt16LE(28);
            if (start + compressed > directoryOffset) throw failure(400, "The zip archive is damaged.");

            const streams = [compressed > 0
                ? fs.createReadStream(archive, { start, end: start + compressed - 1 })
                : Readable.from([])];
            if (method === 8 && compressed > 0) streams.push(zlib.createInflateRaw());

            await extraction.file(name, streams, unixMode & 0o111 ? 0o755 : 0o644);
        }
    } finally {
        await BestEffort.settle(handle.close());
    }
}


/* --------------------------------------------------------------- tar */

/* reads exact byte counts from a stream of chunks */
class ByteReader {

    constructor(stream) {
        this.iterator = stream[Symbol.asyncIterator]();
        this.buffer = Buffer.alloc(0);
        this.done = false;
    }

    async fill(length) {
        while (this.buffer.length < length && !this.done) {
            const { value, done } = await this.iterator.next();
            if (done) this.done = true;
            else this.buffer = this.buffer.length === 0 ? value : Buffer.concat([this.buffer, value]);
        }
    }

    async read(length) {
        await this.fill(length);
        const out = this.buffer.subarray(0, length);
        this.buffer = this.buffer.subarray(out.length);
        return out;
    }

    /* `length` bytes as a stream of chunks */
    async *chunks(length) {
        let left = length;
        while (left > 0) {
            await this.fill(1);
            if (this.buffer.length === 0) throw failure(400, "The tar archive ends in the middle of a file.");
            const take = this.buffer.subarray(0, Math.min(left, this.buffer.length));
            this.buffer = this.buffer.subarray(take.length);
            left -= take.length;
            yield take;
        }
    }
}


function field(header, start, length) {
    const raw = header.subarray(start, start + length);
    const nul = raw.indexOf(0);
    return (nul === -1 ? raw : raw.subarray(0, nul)).toString("utf8");
}


function octal(header, start, length) {
    if (header[start] & 0x80) throw failure(400, "Tar entries larger than 8 GB are not supported.");
    const text = field(header, start, length).trim();
    return text === "" ? 0 : parseInt(text, 8);
}


function paxPath(text) {
    for (const record of text.split("\n")) {
        const match = /^\d+ path=(.*)$/.exec(record);
        if (match) return match[1];
    }
    return null;
}


async function extractTar(stream, extraction) {

    const reader = new ByteReader(stream);
    let longName = null;

    try {
        await readEntries(reader, extraction, () => longName, value => { longName = value; });
    } finally {
        await reader.iterator.return?.();
        stream.destroy?.();
    }
}


async function readEntries(reader, extraction, getLongName, setLongName) {

    let records = 0;
    let skippedBytes = 0;
    for (;;) {

        const header = await reader.read(512);
        if (header.length < 512 || header.every(byte => byte === 0)) break;

        if (++records > extraction.maxEntries) throw failure(413, "The tar archive exceeds the record limit.");
        const size = octal(header, 124, 12);
        if (!Number.isSafeInteger(size) || size < 0) throw failure(400, "The tar archive has an invalid entry size.");
        const type = String.fromCharCode(header[156] || 48);
        const prefix = field(header, 257, 6).startsWith("ustar") ? field(header, 345, 155) : "";
        const longName = getLongName();
        const name = longName || (prefix ? `${prefix}/${field(header, 0, 100)}` : field(header, 0, 100));
        const mode = octal(header, 100, 8);
        const padding = (512 - (size % 512)) % 512;
        setLongName(null);

        if (type !== "0" && type !== "7") {
            skippedBytes += size;
            if (size > MAX_TAR_RECORD_BYTES || skippedBytes > MAX_ARCHIVE_METADATA_BYTES) {
                throw failure(413, "The tar archive exceeds the metadata limit.");
            }
        }
        if (size > extraction.maxBytes - extraction.bytes) {
            throw failure(413, `The archive expands to more than ${extraction.maxBytes} bytes.`);
        }
        if (type === "L" || type === "x") {
            /* a long name (GNU) or extended header (pax) for the next entry */
            const data = Buffer.concat(await collect(reader.chunks(size)));
            const text = data.toString("utf8");
            setLongName(type === "L" ? text.replace(/\0+$/, "") : paxPath(text));
        } else if (type === "0" || type === "7") {
            await extraction.file(name, [reader.chunks(size)], mode & 0o111 ? 0o755 : 0o644);
        } else if (type === "5") {
            await extraction.folder(name);
            await drain(reader.chunks(size));
        } else {
            /* links, devices, global headers: nothing is written */
            await drain(reader.chunks(size));
        }

        await reader.read(padding);
    }
}


async function collect(chunks) {
    const out = [];
    for await (const chunk of chunks) out.push(chunk);
    return out;
}


async function drain(chunks) {
    for await (const chunk of chunks) void chunk;
}


/* --------------------------------------------------------------- entry */

/*
| Extracts `archive` into `destination` (an empty folder, or for a single
| .gz the file to create). Returns what was written.
*/
async function extractArchive(archive, destination, { kind, maxBytes, maxEntries }) {

    const extraction = new Extraction(destination, { maxBytes, maxEntries });

    if (kind === "zip") {
        await extractZip(archive, extraction);
    } else if (kind === "tar") {
        await extractTar(fs.createReadStream(archive), extraction);
    } else if (kind === "tgz") {
        const source = fs.createReadStream(archive);
        const gunzip = zlib.createGunzip();
        source.on("error", error => gunzip.destroy(error));
        await extractTar(source.pipe(gunzip), extraction).finally(() => source.destroy());
    } else if (kind === "gz") {
        await pipeline(
            fs.createReadStream(archive),
            zlib.createGunzip(),
            extraction.counter(),
            fs.createWriteStream(destination, { flags: "wx", mode: 0o644 })
        );
        extraction.files = 1;
    } else {
        throw failure(400, "Only .zip, .tar, .tar.gz, .tgz and .gz archives can be extracted.");
    }

    return { files: extraction.files, folders: extraction.folders, bytes: extraction.bytes };
}


module.exports = {
    archiveKind,
    archiveStem,
    extractArchive,
    safeEntryPath
};
