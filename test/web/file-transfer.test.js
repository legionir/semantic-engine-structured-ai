"use strict";

/*
| Copy and extract in the console file manager: archives are built here,
| byte by byte, so the test needs no zip or tar tool. Extraction must land
| in a fresh folder beside the archive, refuse names that leave it (zip
| slip), skip links, stop at its caps and leave nothing behind on failure.
*/

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const zlib = require("zlib");

const REPO = path.resolve(__dirname, "..", "..");
const { FileManager } = require(path.join(REPO, "web", "server", "console", "file-manager"));
const { archiveKind, archiveStem, safeEntryPath } = require(path.join(REPO, "web", "server", "console", "archive-extract"));
const { createZip } = require(path.join(REPO, "web", "server", "console", "archive-create"));

const TEMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "file-transfer-")));
const ROOT = path.join(TEMP, "root");
const results = [];
const CAPS = { maxBytes: 1024 * 1024, maxEntries: 100 };


async function test(name, fn) {
    try {
        await fn();
        results.push({ name, ok: true });
        console.log(`  ok   ${name}`);
    } catch (error) {
        results.push({ name, ok: false });
        console.log(`  FAIL ${name}\n       ${error && error.stack ? error.stack.split("\n").slice(0, 4).join("\n       ") : error}`);
    }
}


async function rejects(promise, status, pattern) {
    let caught = null;
    try {
        await promise;
    } catch (error) {
        caught = error;
    }
    assert.ok(caught, `expected a ${status} refusal`);
    assert.equal(caught.status, status, caught.message);
    if (pattern) assert.match(caught.message, pattern);
    return caught;
}


function crc32(buffer) {
    let crc = ~0;
    for (const byte of buffer) {
        crc ^= byte;
        for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
    return ~crc >>> 0;
}


/* entries: [{ name, data?, deflate? }] — a name ending in / is a folder */
function makeZip(entries) {
    const locals = [];
    const centrals = [];
    let offset = 0;
    for (const entry of entries) {
        const name = Buffer.from(entry.name);
        const data = Buffer.from(entry.data || "");
        const body = entry.deflate ? zlib.deflateRawSync(data) : data;
        const local = Buffer.alloc(30);
        local.writeUInt32LE(0x04034b50, 0);
        local.writeUInt16LE(20, 4);
        local.writeUInt16LE(entry.deflate ? 8 : 0, 8);
        local.writeUInt32LE(crc32(data), 14);
        local.writeUInt32LE(body.length, 18);
        local.writeUInt32LE(data.length, 22);
        local.writeUInt16LE(name.length, 26);
        const central = Buffer.alloc(46);
        central.writeUInt32LE(0x02014b50, 0);
        central.writeUInt16LE(20, 4);
        central.writeUInt16LE(20, 6);
        central.writeUInt16LE(entry.deflate ? 8 : 0, 10);
        central.writeUInt32LE(crc32(data), 16);
        central.writeUInt32LE(body.length, 20);
        central.writeUInt32LE(data.length, 24);
        central.writeUInt16LE(name.length, 28);
        central.writeUInt32LE(offset, 42);
        locals.push(local, name, body);
        centrals.push(central, name);
        offset += local.length + name.length + body.length;
    }
    const directory = Buffer.concat(centrals);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(entries.length, 8);
    end.writeUInt16LE(entries.length, 10);
    end.writeUInt32LE(directory.length, 12);
    end.writeUInt32LE(offset, 16);
    return Buffer.concat([...locals, directory, end]);
}


/* entries: [{ name, data?, type? }] with type "0" file, "5" folder, "2" symlink */
function makeTar(entries) {
    const blocks = [];
    for (const entry of entries) {
        const data = Buffer.from(entry.data || "");
        const header = Buffer.alloc(512);
        header.write(entry.name, 0, 100);
        header.write("0000644\0", 100);
        header.write("0000000\0", 108);
        header.write("0000000\0", 116);
        header.write(`${data.length.toString(8).padStart(11, "0")}\0`, 124);
        header.write("00000000000\0", 136);
        header.write(entry.type || "0", 156);
        if (entry.link) header.write(entry.link, 157, 100);
        header.write("ustar\0", 257);
        header.write("00", 263);
        header.fill(" ", 148, 156);
        let sum = 0;
        for (const byte of header) sum += byte;
        header.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148);
        blocks.push(header, data, Buffer.alloc((512 - (data.length % 512)) % 512));
    }
    blocks.push(Buffer.alloc(1024));
    return Buffer.concat(blocks);
}


const read = relative => fs.readFileSync(path.join(ROOT, relative), "utf8");
const exists = relative => fs.existsSync(path.join(ROOT, relative));


async function main() {

    console.log("file manager: copy, extract and zip");
    fs.mkdirSync(path.join(ROOT, "src", "deep"), { recursive: true });
    fs.writeFileSync(path.join(ROOT, "src", "a.txt"), "alpha");
    fs.writeFileSync(path.join(ROOT, "src", "deep", "b.sh"), "echo b\n", { mode: 0o755 });
    const files = new FileManager({ root: ROOT, maxBytes: () => 1024 * 1024 });

    await test("archive names: kinds, stems and entry paths", async () => {
        assert.deepEqual(["a.zip", "a.tar", "a.tar.gz", "a.TGZ", "a.gz", "a.txt"].map(archiveKind), ["zip", "tar", "tgz", "tgz", "gz", null]);
        assert.deepEqual(["site.zip", "pkg.tar.gz", "notes.txt.gz", ".zip"].map(archiveStem), ["site", "pkg", "notes.txt", ".zip-extracted"]);
        assert.equal(safeEntryPath("./dir//x.txt"), "dir/x.txt");
        assert.throws(() => safeEntryPath("../x"), error => error.status === 400);
        assert.throws(() => safeEntryPath("/etc/passwd"), error => error.status === 400);
        assert.throws(() => safeEntryPath("C:\\x"), error => error.status === 400);
    });

    await test("copy() copies a file or a folder and refuses clashes and a folder into itself", async () => {
        const copied = await files.copy("src", "src-copy");
        assert.deepEqual([copied.path, copied.type], ["src-copy", "directory"]);
        assert.equal(read("src-copy/deep/b.sh"), "echo b\n");
        if (process.platform !== "win32") {
            assert.equal(fs.statSync(path.join(ROOT, "src-copy", "deep", "b.sh")).mode & 0o777, 0o755, "the mode is kept");
        }
        assert.equal((await files.copy("src/a.txt", "a-copy.txt")).path, "a-copy.txt");
        assert.equal(read("a-copy.txt"), "alpha");
        await rejects(files.copy("src", "src-copy"), 409);
        await rejects(files.copy("src", "src/inner"), 400, /into itself/);
        await rejects(files.copy("missing", "x"), 404);
        await rejects(files.copy(".", "x"), 400);
        await rejects(files.copy("src", "../outside"), 400);
        assert.equal(read("src/a.txt"), "alpha", "the source is untouched");
    });

    await test("extract() unpacks a zip (stored and deflated) into a folder named after it", async () => {
        fs.writeFileSync(path.join(ROOT, "site.zip"), makeZip([
            { name: "site/" },
            { name: "site/index.html", data: "<h1>hi</h1>" },
            { name: "site/css/app.css", data: "body{}".repeat(50), deflate: true },
            { name: "empty.txt" }
        ]));
        const done = await files.extract("site.zip", CAPS);
        assert.deepEqual([done.entry.path, done.entry.type], ["site", "directory"]);
        assert.equal(read("site/site/index.html"), "<h1>hi</h1>");
        assert.equal(read("site/site/css/app.css"), "body{}".repeat(50));
        assert.equal(read("site/empty.txt"), "");
        assert.equal(done.files, 3);

        const again = await files.extract("site.zip", CAPS);
        assert.equal(again.entry.path, "site-2", "a second extraction never mixes into the first");
        fs.writeFileSync(path.join(ROOT, "site-3"), "an existing file");
        fs.mkdirSync(path.join(ROOT, "site-4"));
        const third = await files.extract("site.zip", CAPS);
        assert.equal(third.entry.path, "site-5");
        assert.equal(read("site-3"), "an existing file");
        assert.deepEqual(fs.readdirSync(path.join(ROOT, "site-4")), []);
        assert.equal(read("site/site/index.html"), "<h1>hi</h1>");
        assert.ok(!fs.readdirSync(ROOT).some(name => name.startsWith(".file-stage-")));
    });

    await test("extract() unpacks tar and tar.gz, skipping links", async () => {
        const tar = makeTar([
            { name: "pkg/", type: "5" },
            { name: "pkg/readme.md", data: "# pkg" },
            { name: "pkg/link", type: "2", link: "/etc/passwd" }
        ]);
        fs.writeFileSync(path.join(ROOT, "pkg.tar"), tar);
        fs.writeFileSync(path.join(ROOT, "bundle.tgz"), zlib.gzipSync(tar));

        const plain = await files.extract("pkg.tar", CAPS);
        assert.equal(plain.entry.path, "pkg");
        assert.equal(read("pkg/pkg/readme.md"), "# pkg");
        assert.ok(!exists("pkg/pkg/link"), "a link is never created");

        const zipped = await files.extract("bundle.tgz", CAPS);
        assert.equal(zipped.entry.path, "bundle");
        assert.equal(read("bundle/pkg/readme.md"), "# pkg");
    });

    await test("archive folder publication refuses an unavailable Windows system facility", async () => {
        const publish = require("../../web/server/console/windows-directory-publish");
        const original = process.env.SystemRoot;
        delete process.env.SystemRoot;
        try {
            await assert.rejects(publish(path.join(ROOT, "src"), path.join(ROOT, "not-published")),
                error => error.status === 503 && /built-in Windows PowerShell/.test(error.message));
            assert.ok(!exists("not-published"));
            assert.equal(read("src/a.txt"), "alpha");
        } finally {
            if (original !== undefined) process.env.SystemRoot = original;
        }
    });

    if (process.platform === "win32") {
        await test("Windows folder publication preserves every occupied destination", async () => {
            const publish = require("../../web/server/console/windows-directory-publish");
            const parent = fs.mkdtempSync(path.join(ROOT, "publication-"));
            const source = path.join(parent, "complete folder");
            const empty = path.join(parent, "empty");
            const populated = path.join(parent, "populated");
            const file = path.join(parent, "kept.txt");
            fs.mkdirSync(source);
            fs.mkdirSync(empty);
            fs.mkdirSync(populated);
            fs.writeFileSync(path.join(source, "complete.txt"), "ready");
            fs.writeFileSync(path.join(populated, "original.txt"), "keep folder");
            fs.writeFileSync(file, "keep file");
            for (const target of [empty, populated, file]) {
                await assert.rejects(publish(source, target), error => [403, 409].includes(error.status));
                assert.equal(fs.readFileSync(path.join(source, "complete.txt"), "utf8"), "ready");
            }
            assert.deepEqual(fs.readdirSync(empty), []);
            assert.equal(fs.readFileSync(path.join(populated, "original.txt"), "utf8"), "keep folder");
            assert.equal(fs.readFileSync(file, "utf8"), "keep file");
            const destination = path.join(parent, "published café");
            await publish(source, destination);
            assert.ok(!fs.existsSync(source));
            assert.equal(fs.readFileSync(path.join(destination, "complete.txt"), "utf8"), "ready");
        });
    }

    await test("extract() turns a .gz into the single file it holds", async () => {
        fs.writeFileSync(path.join(ROOT, "notes.txt.gz"), zlib.gzipSync("remember"));
        const done = await files.extract("notes.txt.gz", CAPS);
        assert.deepEqual([done.entry.path, done.entry.type], ["notes.txt", "file"]);
        assert.equal(read("notes.txt"), "remember");
    });

    await test("a zip slip, a bomb or too many entries is refused and leaves nothing behind", async () => {
        fs.writeFileSync(path.join(ROOT, "evil.zip"), makeZip([
            { name: "ok.txt", data: "fine" },
            { name: "../../escaped.txt", data: "gotcha" }
        ]));
        await rejects(files.extract("evil.zip", CAPS), 400, /leaves its folder/);
        assert.ok(!exists("evil"), "the half-made folder is removed");
        assert.ok(!fs.existsSync(path.join(TEMP, "escaped.txt")));

        fs.writeFileSync(path.join(ROOT, "bomb.zip"), makeZip([{ name: "zeros", data: "\0".repeat(200000), deflate: true }]));
        await rejects(files.extract("bomb.zip", { maxBytes: 10000, maxEntries: 100 }), 413);
        assert.ok(!exists("bomb"));

        fs.writeFileSync(path.join(ROOT, "many.tar"), makeTar([1, 2, 3, 4].map(index => ({ name: `f${index}`, data: "x" }))));
        await rejects(files.extract("many.tar", { maxBytes: 10000, maxEntries: 3 }), 413);
        assert.ok(!exists("many"));
    });

    await test("extract() refuses what is not an archive, a damaged one and a path outside the root", async () => {
        await rejects(files.extract("src/a.txt", CAPS), 400, /can be extracted/);
        fs.writeFileSync(path.join(ROOT, "broken.zip"), "not a zip at all");
        await rejects(files.extract("broken.zip", CAPS), 400);
        assert.ok(!exists("broken"));
        await rejects(files.extract("missing.zip", CAPS), 404);
        await rejects(files.extract("../x.zip", CAPS), 400);
    });

    /* the names of a zip's central directory, the table of contents */
    function centralNames(bytes) {
        let end = -1;
        for (let at = bytes.length - 22; at >= 0; at--) {
            if (bytes.readUInt32LE(at) === 0x06054b50) { end = at; break; }
        }
        assert.notEqual(end, -1, "the zip has an end record");
        const count = bytes.readUInt16LE(end + 10);
        const offset = bytes.readUInt32LE(end + 16);
        const names = [];
        let at = offset;
        for (let index = 0; index < count; index++) {
            const nameLength = bytes.readUInt16LE(at + 28);
            names.push(bytes.subarray(at + 46, at + 46 + nameLength).toString("utf8"));
            at += 46 + nameLength + bytes.readUInt16LE(at + 30) + bytes.readUInt16LE(at + 32);
        }
        return names;
    }

    const zipOf = async (folder, options = CAPS) => {
        const chunks = [];
        for await (const chunk of await createZip(folder, options)) chunks.push(chunk);
        return Buffer.concat(chunks);
    };

    await test("createZip() zips a folder this server's own extractor reads again", async () => {
        fs.mkdirSync(path.join(ROOT, "pack", "sub"), { recursive: true });
        fs.writeFileSync(path.join(ROOT, "pack", "a.txt"), "alpha");
        fs.writeFileSync(path.join(ROOT, "pack", "sub", "b.txt"), "beta".repeat(50));

        const bytes = await zipOf(path.join(ROOT, "pack"));
        assert.deepEqual([...bytes.subarray(0, 4)], [0x50, 0x4b, 0x03, 0x04], "a PK zip");

        fs.writeFileSync(path.join(ROOT, "made.zip"), bytes);
        const done = await files.extract("made.zip", CAPS);
        assert.deepEqual([done.entry.path, done.files], ["made", 2]);
        assert.equal(read("made/a.txt"), "alpha");
        assert.equal(read("made/sub/b.txt"), "beta".repeat(50));
    });

    await test("createZip() never follows a link out of the root and stops at its caps", async () => {
        if (process.platform !== "win32") {
            fs.writeFileSync(path.join(ROOT, "outside-secret.txt"), "keep out");
            fs.symlinkSync(path.join(ROOT, "outside-secret.txt"), path.join(ROOT, "pack", "link.txt"));
            const names = centralNames(await zipOf(path.join(ROOT, "pack")));
            assert.ok(!names.includes("link.txt"), `a symlink is never an entry: ${names.join(", ")}`);
            assert.ok(!names.some(name => name.includes("secret")), names.join(", "));
            fs.rmSync(path.join(ROOT, "pack", "link.txt"));
        }

        await rejects(zipOf(path.join(ROOT, "pack"), { maxEntries: 1, maxBytes: 1024 * 1024 }), 413, /more than 1 entries/);
        await rejects(zipOf(path.join(ROOT, "pack"), { maxEntries: 100, maxBytes: 10 }), 413, /larger than 10 bytes/);
    });

    const failed = results.filter(item => !item.ok);
    console.log(`\n${results.length - failed.length}/${results.length} passed`);
    fs.rmSync(TEMP, { recursive: true, force: true, maxRetries: 5 });
    process.exit(failed.length === 0 ? 0 : 1);
}


main().catch(error => {
    console.error(error);
    fs.rmSync(TEMP, { recursive: true, force: true, maxRetries: 5 });
    process.exit(1);
});
