"use strict";

/*
|--------------------------------------------------------------------------|
| Zip creation for the console file manager
|--------------------------------------------------------------------------|
|
| The counterpart of archive-extract.js: a folder below a root becomes a
| .zip, streamed, with Node's own zlib — no external tool, so it works
| the same on every host. The walk never leaves the root: symlinks and
| special files are skipped, and the entry count and the total bytes are
| capped before the first byte of the response. Every file entry carries
| a data descriptor, so nothing is buffered, and the central directory
| (which this server's own extractor reads first) holds the real sizes.
|--------------------------------------------------------------------------|
*/

const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const { addAbortSignal, Readable, Transform } = require("stream");
const { pipeline } = require("stream/promises");
const core = require("../../../agent");
const boundary = core.WorkspaceBoundary;
const SecretStore = core.SecretStore;


const DEFAULTS = Object.freeze({ maxEntries: 5000, maxBytes: 1024 * 1024 * 1024 });


function failure(status, message) {
    return Object.assign(new Error(message), { status });
}


/* crc32 (IEEE), chained: crc32(chunk, previous) -> the next value */
const CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let index = 0; index < 256; index++) {
        let value = index;
        for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xEDB88320 ^ (value >>> 1) : value >>> 1;
        table[index] = value >>> 0;
    }
    return table;
})();

function crc32(chunk, previous = 0) {
    let value = ~previous;
    for (let index = 0; index < chunk.length; index++) value = CRC_TABLE[(value ^ chunk[index]) & 0xff] ^ (value >>> 8);
    return ~value >>> 0;
}


/* the MS-DOS date and time a zip header carries */
function dosDateTime(date) {
    return {
        time: (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1),
        date: ((Math.min(Math.max(date.getFullYear(), 1980), 2107) - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate()
    };
}


/*
| Every regular file and folder below the directory, inside the caps.
| readdir names never hold "..", a symlink is never followed, and a file
| that vanished between readdir and stat is simply not part of the zip.
*/
function permitted(root, target, excluded) {
    const real = boundary.realpath(target);
    /* Reject redirection anywhere in the archived path, including after discovery. */
    return boundary.isInsideRoot(root, real) && boundary.isInsideRoot(target, real) &&
        boundary.isInsideRoot(real, target) && !excluded.some(item => boundary.isInsideRoot(item, real));
}

function safeEntry(root, target, excluded) {
    try {
        if (!permitted(root, target, excluded)) return null;
        const stat = fs.lstatSync(target);
        return stat.isFile() && stat.nlink > 1 ? null : stat; /* origin of a hard link cannot be established here */
    } catch (error) {
        if (["ENOENT", "ENOTDIR", "EACCES", "EPERM"].includes(error.code)) return null;
        throw error;
    }
}

async function collect(directory, { maxEntries, maxBytes, excluded, signal }) {

    const folders = [];
    const files = [];
    const queue = [{ full: directory, rel: "" }];
    let bytes = 0;

    while (queue.length) {
        const { full, rel } = queue.pop();
        signal?.throwIfAborted();
        if (!safeEntry(directory, full, excluded)?.isDirectory()) continue;
        let entries;
        try {
            entries = await fs.promises.readdir(full, { withFileTypes: true });
        } catch (error) {
            if (error.code === "ENOENT" || error.code === "EACCES") continue; /* unreadable here: skip it */
            throw error;
        }
        for (const entry of entries) {
            signal?.throwIfAborted();
            const child = path.join(full, entry.name);
            const name = rel === "" ? entry.name : `${rel}/${entry.name}`;
            if (entry.isSymbolicLink() || entry.name.startsWith(".file-stage-") || entry.name.startsWith(".agent-stage-")) continue; /* a link never carries data out of the root */
            if (entry.isDirectory()) {
                if (!safeEntry(directory, child, excluded)?.isDirectory()) continue;
                if (folders.length + files.length + 1 > maxEntries) throw failure(413, `The folder holds more than ${maxEntries} entries.`);
                folders.push(name);
                queue.push({ full: child, rel: name });
                continue;
            }
            if (!entry.isFile()) continue; /* sockets, fifos, devices */
            const stats = safeEntry(directory, child, excluded);
            if (!stats?.isFile()) continue;
            if (folders.length + files.length + 1 > maxEntries) throw failure(413, `The folder holds more than ${maxEntries} entries.`);
            bytes += stats.size;
            if (bytes > maxBytes) throw failure(413, `The folder is larger than ${maxBytes} bytes.`);
            files.push({ name, full: child, size: stats.size, mtime: stats.mtime, ino: stats.ino, dev: stats.dev });
        }
    }

    folders.sort();
    files.sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
    return { folders, files };
}


/* a folder entry: no content, so no data descriptor either */
function directoryHeader(name) {
    const text = Buffer.from(`${name}/`, "utf8");
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(0x0800, 6); /* utf-8 names */
    header.writeUInt16LE(0, 8);      /* stored */
    header.writeUInt16LE(0, 10);
    header.writeUInt16LE(0, 12);
    header.writeUInt16LE(text.length, 26);
    header.writeUInt16LE(0, 28);
    return Buffer.concat([header, text]);
}


/* a file entry: sizes and crc come in the data descriptor that follows */
function fileHeader(file, method, stamp) {
    const text = Buffer.from(file.name, "utf8");
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(0x0808, 6); /* utf-8 names + a data descriptor follows */
    header.writeUInt16LE(method, 8);
    header.writeUInt16LE(stamp.time, 10);
    header.writeUInt16LE(stamp.date, 12);
    header.writeUInt16LE(text.length, 26);
    header.writeUInt16LE(0, 28);
    return Buffer.concat([header, text]);
}


function dataDescriptor(crc, compressed, size) {
    const buffer = Buffer.alloc(16);
    buffer.writeUInt32LE(0x08074b50, 0);
    buffer.writeUInt32LE(crc, 4);
    buffer.writeUInt32LE(compressed, 8);
    buffer.writeUInt32LE(size, 12);
    return buffer;
}


function centralHeader(entry) {
    const text = Buffer.from(entry.name, "utf8");
    const header = Buffer.alloc(46);
    header.writeUInt32LE(0x02014b50, 0);
    header.writeUInt16LE(0x0314, 4); /* made by: unix, 2.0 */
    header.writeUInt16LE(20, 6);
    header.writeUInt16LE(entry.flags, 8);
    header.writeUInt16LE(entry.method, 10);
    header.writeUInt16LE(entry.stamp.time, 12);
    header.writeUInt16LE(entry.stamp.date, 14);
    header.writeUInt32LE(entry.crc, 16);
    header.writeUInt32LE(entry.compressed, 20);
    header.writeUInt32LE(entry.size, 24);
    header.writeUInt16LE(text.length, 28);
    header.writeUInt32LE(entry.attributes, 38);
    header.writeUInt32LE(entry.offset, 42);
    return Buffer.concat([header, text]);
}


function endRecord(count, directorySize, directoryOffset) {
    const buffer = Buffer.alloc(22);
    buffer.writeUInt32LE(0x06054b50, 0);
    buffer.writeUInt16LE(count, 8);
    buffer.writeUInt16LE(count, 10);
    buffer.writeUInt32LE(directorySize, 12);
    buffer.writeUInt32LE(directoryOffset, 16);
    return buffer;
}


/* every byte of the zip, one entry at a time */
async function* zipChunks({ folders, files }, root, { excluded, maxBytes, signal }) {

    let remaining = maxBytes;

    const STORED_BELOW = 64; /* smaller files are stored, not deflated */
    const central = [];
    let offset = 0;
    const take = buffer => {
        offset += buffer.length;
        return buffer;
    };

    for (const name of folders) {
        const start = offset;
        yield take(directoryHeader(name));
        central.push({
            name: `${name}/`,
            flags: 0x0800,
            method: 0,
            stamp: { time: 0, date: 0 },
            crc: 0,
            compressed: 0,
            size: 0,
            attributes: (0o040755 << 16) >>> 0,
            offset: start
        });
    }

    for (const file of files) {
        signal?.throwIfAborted();
        if (!safeEntry(root, file.full, excluded)?.isFile()) continue;
        const stamp = dosDateTime(file.mtime);
        const method = file.size < STORED_BELOW ? 0 : 8;
        let handle;
        try {
            /* O_NOFOLLOW where the platform has it: a file replaced by a link is refused here */
            handle = await fs.promises.open(file.full, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0));
        } catch (error) {
            continue; /* vanished, unreadable or a link: it is not part of the zip */
        }
        try {
            const stats = await handle.stat();
            const current = safeEntry(root, file.full, excluded);
            if (!stats.isFile() || stats.nlink > 1 || stats.ino !== file.ino || stats.dev !== file.dev ||
                !current?.isFile() || current.ino !== stats.ino || current.dev !== stats.dev) continue;
            const attributes = (((stats.mode & 0o111) ? 0o100755 : 0o100644) << 16) >>> 0;
            const start = offset;
            yield take(fileHeader(file, method, stamp));
            let crc = 0;
            let size = 0;
            let compressed = 0;
            const source = handle.createReadStream();
            if (signal) addAbortSignal(signal, source);
            const account = chunk => {
                remaining -= chunk.length;
                if (remaining < 0) throw failure(413, "Folder grew beyond the ZIP byte limit.");
                crc = crc32(chunk, crc);
                size += chunk.length;
            };
            try {
                if (method === 0) {
                    for await (const chunk of source) {
                        account(chunk);
                        yield take(chunk);
                    }
                } else {
                    const deflate = zlib.createDeflateRaw();
                    const meter = new Transform({ transform(chunk, encoding, done) {
                        try {
                            account(chunk);
                            done(null, chunk);
                        } catch (error) {
                            done(error);
                        }
                    } });
                    const feeding = pipeline(source, meter, deflate, { signal });
                    /* Observe early rejection while the consumer is paused in a yield. */
                    core.BestEffort.observed(feeding);
                    try {
                        for await (const chunk of deflate) {
                            compressed += chunk.length;
                            yield take(chunk);
                        }
                        await feeding;
                    } finally {
                        deflate.destroy();
                        await core.BestEffort.settle(feeding);
                    }
                }
            } finally {
                source.destroy();
            }
            yield take(dataDescriptor(crc, method === 0 ? size : compressed, size));
            central.push({
                name: file.name,
                flags: 0x0808,
                method,
                stamp,
                crc,
                compressed: method === 0 ? size : compressed,
                size,
                attributes,
                offset: start
            });
        } finally {
            await handle.close();
        }
    }

    const directoryStart = offset;
    for (const entry of central) yield take(centralHeader(entry));
    const directorySize = offset - directoryStart;
    yield take(endRecord(central.length, directorySize, directoryStart));
}


/*
| The zip stream for a folder. The walk (and with it every refusal) runs
| before the first byte is produced, so the route can still answer with
| a status and a message.
*/
async function createZip(directory, options = {}) {
    const root = boundary.realpath(directory);
    const excluded = [path.dirname(SecretStore.storeFile()), SecretStore.keyFile(), SecretStore.storeFile(),
        ...(options.exclude || [])].map(file => boundary.canonicalPath(path.resolve(file)));
    if (excluded.some(item => boundary.isInsideRoot(item, root))) throw failure(403, "Private application data cannot be exported.");
    const limits = {
        excluded,
        signal: options.signal,
        maxEntries: Number(options.maxEntries) > 0 ? Number(options.maxEntries) : DEFAULTS.maxEntries,
        maxBytes: Number(options.maxBytes) > 0 ? Number(options.maxBytes) : DEFAULTS.maxBytes
    };
    const entries = await collect(root, limits);
    const stream = Readable.from(zipChunks(entries, root, limits), { objectMode: false });
    return options.signal ? addAbortSignal(options.signal, stream) : stream;
}


module.exports = { createZip };
