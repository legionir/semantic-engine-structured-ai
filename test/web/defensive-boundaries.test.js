"use strict";

const assert = require("assert/strict");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const zlib = require("zlib");
const { Readable, Writable } = require("stream");
const { pipeline } = require("stream/promises");

const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "defensive-boundaries-")));
const root = path.join(temp, "project");
const privateDir = path.join(root, "private-data");
fs.mkdirSync(privateDir, { recursive: true });
process.env.STRUCTURED_AI_ROOT = path.join(temp, "runtime");
process.env.STRUCTURED_AI_DATA_HOME = privateDir;
process.env.WORKSPACE_ROOT = root;
process.env.SECRET_STORE_KEY_FILE = path.join(root, "custom-key.bin");
process.env.GIT_CLONE_TOKEN = "fake-token";
process.env.GIT_CLONE_CREDENTIAL_ORIGINS = JSON.stringify({ "https://code.example.com": "GIT_CLONE_TOKEN" });

const core = require("../../agent");
const { FileManager } = require("../../web/server/console/file-manager");
const { createZip } = require("../../web/server/console/archive-create");
const { extractArchive } = require("../../web/server/console/archive-extract");
const { createTunnels } = require("../../web/server/preview/tunnels");
const { writeAgentFile, deleteAgentFile } = require("../../web/server/console/agent-records");

const tests = [];
const test = (name, run) => tests.push([name, run]);

function mockResponse(value) {
    const stream = Readable.from([Buffer.from(JSON.stringify({ value }))]);
    return Object.assign(stream, { statusCode: 200, headers: {} });
}

test("A10: project agent CRUD shares the bounded loader and exclusive create", () => {
    const body = { description: "description", instructions: "instructions" };
    writeAgentFile(root, "reviewer", body, { create: true });
    assert.throws(() => writeAgentFile(root, "reviewer", body, { create: true }), { code: "EEXIST" });
    assert.equal(core.MarkdownAgents.readAgentDefinitions(root)[0].name, "reviewer.md");
    deleteAgentFile(root, "reviewer");
    assert.deepEqual(core.MarkdownAgents.readAgentDefinitions(root), []);
});

test("A10: uploads and extraction preserve the first complete publication", async () => {
    const manager = new FileManager({ root });
    const outcomes = await Promise.allSettled(["first", "second"].map(text => manager.upload("memo.txt", Readable.from([Buffer.from(text)]))));
    assert.equal(outcomes.filter(item => item.status === "fulfilled").length, 1);
    assert.equal(outcomes.find(item => item.status === "rejected").reason.status, 409);
    await assert.rejects(manager.upload("abandoned.txt", Readable.from([Buffer.from("long")]), { maxBytes: 1 }), { status: 413 });
    fs.writeFileSync(path.join(root, "memo.txt.gz"), zlib.gzipSync("unpacked"));
    const result = await manager.extract("memo.txt.gz", { maxBytes: 10_000, maxEntries: 10 });
    assert.equal(result.entry.path, "memo-2.txt");
    assert.equal(fs.readFileSync(path.join(root, "memo-2.txt"), "utf8"), "unpacked");
    assert.ok(!fs.readdirSync(root).some(name => name.startsWith(".file-stage-")));
});

test("A17: archive metadata and skipped records have independent limits", async () => {
    const archive = path.join(temp, "record-limit.tar");
    const record = Buffer.alloc(512);
    record.write("example", 0);
    record.write("00000000000", 124);
    record[156] = "2".charCodeAt(0);
    fs.writeFileSync(archive, Buffer.concat([record, record, Buffer.alloc(512)]));
    const destination = fs.mkdtempSync(path.join(temp, "bounded-archive-"));
    await assert.rejects(() => extractArchive(archive, destination, { kind: "tar", maxBytes: 1000, maxEntries: 1 }), { status: 413 });
    assert.deepEqual(fs.readdirSync(destination), []);
});

test("A10: retention only ages uploads and bounded reads use the owned file", () => {
    const retention = require("../../agent/persistence/Retention");
    const uploadDir = path.join(root, "upload_tmp");
    fs.mkdirSync(uploadDir);
    const picture = path.join(uploadDir, "picture.png");
    fs.writeFileSync(picture, "example bytes");
    assert.equal(core.WorkspaceBoundary.readProjectFile(root, "upload_tmp/picture.png", 4).bytes, null);
    assert.equal(core.WorkspaceBoundary.readProjectFile(root, "upload_tmp/picture.png", 20).bytes.toString(), "example bytes");
    assert.deepEqual(retention.sweepUploads(root), []);
    const old = new Date(Date.now() - 2 * 86400000);
    fs.utimesSync(picture, old, old);
    assert.deepEqual(retention.sweepUploads(root), ["picture.png"]);
    assert.equal(fs.existsSync(path.join(root, "memo.txt")), true);
});

test("A31/A33: streamed ZIP round-trips a multi-chunk file and omits private data and the configured key", async () => {
    const payload = crypto.randomBytes(512 * 1024);
    const zipFile = path.join(temp, "archive.zip");
    const destination = path.join(temp, "contents");
    fs.writeFileSync(path.join(root, "payload.bin"), payload);
    fs.writeFileSync(path.join(privateDir, "private-note.txt"), "private fixture");
    fs.writeFileSync(process.env.SECRET_STORE_KEY_FILE, "key fixture");
    fs.mkdirSync(destination);
    const signal = AbortSignal.timeout(3_000);
    await pipeline(await createZip(root, { signal }), fs.createWriteStream(zipFile), { signal });
    await extractArchive(zipFile, destination, { kind: "zip", maxBytes: 1024 * 1024, maxEntries: 100 });
    assert.deepEqual(fs.readFileSync(path.join(destination, "payload.bin")), payload);
    assert.equal(fs.existsSync(path.join(destination, "private-data")), false);
    assert.equal(fs.existsSync(path.join(destination, "custom-key.bin")), false);
    assert.equal(core.WorkspaceBoundary.isSecretStoreFile(process.env.SECRET_STORE_KEY_FILE), true);
});

test("A33: cancelling a ZIP closes its response pipeline", async () => {
    const abort = new AbortController();
    const zip = await createZip(root, { signal: abort.signal });
    const output = new Writable({ write(chunk, encoding, done) { abort.abort(); done(); } });
    await assert.rejects(pipeline(zip, output, { signal: abort.signal }), { name: "AbortError" });
    assert.equal(zip.destroyed, true);
});

test("A33: rejected and cancelled gateway startups release capacity and do not spawn", async () => {
    const spawn = () => assert.fail("no provider should start");
    const failure = createTunnels({ startGateway: async () => { throw new Error("gateway unavailable"); }, spawn });
    for (let port = 6500; port < 6506; port++) {
        assert.equal((await failure.start(port, "cloudflared")).status, "failed");
    }
    let release;
    let closed = 0;
    const tunnels = createTunnels({ startGateway: () => new Promise(resolve => { release = resolve; }), spawn });
    const starting = tunnels.start(6500, "cloudflared");
    await Promise.resolve();
    tunnels.stop(tunnels.list()[0].id);
    assert.equal((await starting).status, "stopped");
    release({ port: 12345, close: () => { closed++; } });
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(closed, 1);
    assert.deepEqual(tunnels.list(), []);
});

test("A42: safe address classification and pinning are independent of DNS changes", async () => {
    const { load, publicAddress, pinnedLookup } = core.WidgetSource;
    assert.equal(publicAddress("1.1.1.1"), true);
    assert.equal(publicAddress("2606:4700:4700::1111"), true);
    assert.equal(publicAddress("::ffff:7f00:1"), false);
    assert.equal(publicAddress("169.254.1.1"), false);
    let calls = 0;
    let answer = "1.1.1.1";
    const widget = { id: "policy-fixture", source: { url: "https://widget.example.com/data", refresh: 600 }, fields: [{ path: "value" }] };
    const lookup = async () => [{ address: answer, family: 4 }];
    const request = (url, address) => {
        calls++;
        assert.equal(url.hostname, "widget.example.com");
        pinnedLookup(address)(url.hostname, { all: true }, (error, results) => assert.deepEqual(results, [address]));
        return mockResponse("ok");
    };
    assert.deepEqual((await load(widget, { lookup, request })).values, ["ok"]);
    assert.equal((await load(widget, { lookup, request })).ok, true);
    assert.equal(calls, 1);
    answer = "127.0.0.1";
    assert.equal((await load(widget, { lookup, request, allowPrivate: true })).ok, true);
    assert.equal((await load(widget, { lookup, request })).ok, false);
    assert.equal(calls, 2);
});

test("A46: credential selection requires independent authority and an exact approved origin", () => {
    const { credentialFor, parseUrl } = core.ProjectClone;
    const approved = parseUrl("https://code.example.com/team/project.git");
    assert.deepEqual(credentialFor(approved, null, false), { token: null, source: null });
    assert.throws(() => credentialFor(approved, "GIT_CLONE_TOKEN", false), { status: 403 });
    assert.equal(credentialFor(approved, "GIT_CLONE_TOKEN", true).source, "GIT_CLONE_TOKEN");
    const other = parseUrl("https://other.example.com/team/project.git");
    assert.throws(() => credentialFor(other, "GIT_CLONE_TOKEN", true), { status: 403 });
});

async function main() {
    let passed = 0;
    try {
        for (const [name, run] of tests) {
            try {
                await run();
                console.log(`  ok   ${name}`);
                passed++;
            } catch (error) {
                console.error(`  FAIL ${name}\n${error.stack}`);
                process.exitCode = 1;
            }
        }
        console.log(`${passed}/${tests.length} passed`);
    } finally {
        fs.rmSync(temp, { recursive: true, force: true });
    }
}

void main();
