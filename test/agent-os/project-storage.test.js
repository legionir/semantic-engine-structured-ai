"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const sdk = import("../../web/public/desktop/sdk.js");

function intercept(t, responses) {
    const requests = [];
    t.mock.method(globalThis, "fetch", async (url, options) => {
        requests.push({ url, options });
        assert(responses.length, "Expected a fixture response for each request");
        return responses.shift();
    });
    return requests;
}

const target = "prj-timeline";
const folder = "Daily & weekly/café 東京";
const name = "read me.txt";
const file = `${folder}/${name}`;
const entry = { name, path: file, type: "file", size: 7 };
const revision = "ab".repeat(32);
const textSha256 = "cd".repeat(32);
const expectedParent = "Daily & weekly";

function pathnameAndParams(url) {
    const parsed = new URL(url, "https://fixture.invalid");
    return [parsed.pathname, Object.fromEntries(parsed.searchParams)];
}

test("the trusted shell binds reads to one explicit project and only projects relative file fields", async t => {
    const { OS } = await sdk;
    const requests = intercept(t, [
        Response.json({ root: "ignored drive", path: folder, parent: expectedParent, truncated: true,
            entries: [{ ...entry, revision, mode: "600", mtime_ms: 42 }, { name: "link", path: `${folder}/link`, type: "symlink", size: null }] }),
        Response.json({ ...entry, content: "Fixture", binary: false, too_large: false, textSha256, mtime_ms: 42 }),
        new Response(Uint8Array.from([0, 255, 10]), { headers: { "content-type": "application/octet-stream" } })
    ]);
    assert.throws(() => OS.storage.project(), { code: "STORAGE_INVALID_SCOPE" });
    assert.throws(() => OS.storage.project(""), { code: "STORAGE_INVALID_SCOPE" });
    assert.equal(requests.length, 0);
    const storage = OS.storage.project(target);
    assert(Object.isFrozen(storage));
    assert.deepEqual(Object.keys(storage), ["list", "searchFolder", "previewText", "readBytes", "previewBytes"]);
    assert.deepEqual(await storage.list(folder), { path: folder, parent: expectedParent, truncated: true, entries: [{ ...entry, revision }] });
    assert.deepEqual(await storage.previewText(file, undefined, revision), { path: file, content: "Fixture", binary: false,
        too_large: false, unsupported_encoding: false, textSha256 });
    assert.deepEqual(await storage.readBytes(file, 3, undefined, revision, textSha256), Uint8Array.from([0, 255, 10]));
    assert.deepEqual(requests.map(item => pathnameAndParams(item.url)), [
        ["/api/files", { projectId: target, path: folder, view: "desktop-listed" }],
        ["/api/files/content", { projectId: target, path: file, encoding: "utf8-strict", expected_revision: revision }],
        ["/api/files/download", { projectId: target, path: file, expected_revision: revision }]
    ]);
    assert.deepEqual(requests[2].options.headers, { "x-agent-os-preview-sha256": textSha256 });
    assert(requests.every(({ options }) => options.credentials === "same-origin" && options.redirect === "error" && options.cache === "no-store"));
});

test("not found, forbidden and unexpected folder responses do not trigger a new or default folder request", async t => {
    const { OS } = await sdk;
    const requests = intercept(t, [
        Response.json({ error: "Fixture permission" }, { status: 403 }),
        Response.json({ error: "Fixture absent" }, { status: 404 }),
        Response.json({ path: ".", parent: null, truncated: false, entries: [] }),
        Response.json({ ...entry, path: "different.txt", content: "Different", binary: false, too_large: false })
    ]);
    const storage = OS.storage.project(target);
    await assert.rejects(storage.list(folder), { code: "STORAGE_FORBIDDEN" });
    await assert.rejects(storage.list(folder), { code: "STORAGE_NOT_FOUND" });
    await assert.rejects(storage.list(folder), { code: "STORAGE_UNAVAILABLE" });
    await assert.rejects(storage.previewText(file), { code: "STORAGE_UNAVAILABLE" });
    assert.deepEqual(requests.map(item => pathnameAndParams(item.url)[1].path), [folder, folder, folder, file]);
});

test("the byte reader checks a declared limit and cancels an oversized real stream independently", async t => {
    const { OS } = await sdk;
    let canceled = 0;
    const stream = () => new ReadableStream({
        start(controller) { controller.enqueue(Uint8Array.from([0, 1, 2, 3])); },
        cancel() { canceled++; }
    });
    const binaryType = { "content-type": "application/octet-stream" };
    const requests = intercept(t, [
        new Response(stream(), { headers: { ...binaryType, "content-length": "4" } }),
        new Response(stream(), { headers: binaryType })
    ]);
    const storage = OS.storage.project(target);
    await assert.rejects(storage.readBytes(file, 4 * 1024 * 1024 + 1), { code: "STORAGE_INVALID_SCOPE" });
    assert.equal(requests.length, 0);
    await assert.rejects(storage.readBytes(file, 3), { code: "STORAGE_TOO_LARGE" });
    await assert.rejects(storage.readBytes(file, 3), { code: "STORAGE_TOO_LARGE" });
    assert.equal(canceled, 2);
});

test("keeps compatible exact registered string IDs and refuses an incomplete byte response", async t => {
    const { OS } = await sdk;
    const legacyId = "Fixture legacy ID";
    const requests = intercept(t, [
        Response.json({ path: ".", parent: null, entries: [], truncated: false }),
        new Response(Uint8Array.from([1, 2]), { headers: { "content-type": "application/octet-stream", "content-length": "3" } })
    ]);
    const storage = OS.storage.project(legacyId);
    assert.equal((await storage.list()).path, ".");
    await assert.rejects(storage.readBytes(file, 3), { code: "STORAGE_UNAVAILABLE" });
    assert(requests.every(item => pathnameAndParams(item.url)[1].projectId === legacyId));
});


test("a reviewed copy refuses stale revisions and never retries without its project or revision", async t => {
    const { OS } = await sdk;
    const requests = intercept(t, [Response.json({ error: "Fixture changed" }, { status: 409 })]);
    const storage = OS.storage.project(target);
    await assert.rejects(storage.readBytes(file, 8, undefined, undefined, textSha256), { code: "STORAGE_INVALID_SCOPE" });
    await assert.rejects(storage.readBytes(file, 8, undefined, "no revision"), { code: "STORAGE_INVALID_SCOPE" });
    await assert.rejects(storage.readBytes(file, 8, undefined, revision), { code: "STORAGE_CHANGED" });
    assert.deepEqual(requests.map(item => pathnameAndParams(item.url)), [["/api/files/download", { projectId: target, path: file, expected_revision: revision }]]);
});


test("media preview carries the exact authorized response digest and requires one valid listed revision", async t => {
    const { OS } = await sdk;
    const bytes = Uint8Array.from([0, 1, 2]);
    const type = { "content-type": "application/octet-stream" };
    const requests = intercept(t, [new Response(bytes, { headers: type }),
        new Response(bytes, { headers: { ...type, "x-agent-os-preview-sha256": textSha256 } })]);
    const storage = OS.storage.project(target);
    await assert.rejects(storage.previewBytes(file, 3), { code: "STORAGE_INVALID_SCOPE" });
    await assert.rejects(storage.previewBytes(file, 3, undefined, revision), { code: "STORAGE_UNAVAILABLE" });
    assert.deepEqual(await storage.previewBytes(file, 3, undefined, revision), { bytes, previewSha256: textSha256 });
    assert.deepEqual(requests.map(item => pathnameAndParams(item.url)), Array(2).fill([
        "/api/files/download", { projectId: target, path: file, view: "desktop-preview", expected_revision: revision }
    ]));
});


test("filename search accepts only one exact folder and a bounded result", async t => {
    const { OS } = await sdk;
    const response = { path: folder, parent: expectedParent, truncated: true, entries: [{ ...entry, revision, mtime_ms: 42 }] };
    const calls = intercept(t, [Response.json(response), Response.json({ ...response, entries: Array(121).fill(entry) }),
        Response.json({ ...response, path: ".", parent: null }), Response.json({ error: "Unavailable" }, { status: 404 })]);
    const store = OS.storage.project(target);
    await assert.rejects(store.searchFolder(undefined, "read"), { code: "STORAGE_INVALID_SCOPE" });
    await assert.rejects(store.searchFolder(folder, " "), { code: "STORAGE_INVALID_SCOPE" });
    await assert.rejects(store.searchFolder(folder, "a".repeat(101)), { code: "STORAGE_INVALID_SCOPE" });
    assert.deepEqual(await store.searchFolder(folder, " read "), { ...response, entries: [{ ...entry, revision }] });
    await assert.rejects(store.searchFolder(folder, "read"), { code: "STORAGE_UNAVAILABLE" });
    await assert.rejects(store.searchFolder(folder, "read"), { code: "STORAGE_UNAVAILABLE" });
    await assert.rejects(store.searchFolder(folder, "read"), { code: "STORAGE_NOT_FOUND" });
    assert.deepEqual(calls.map(item => pathnameAndParams(item.url)), Array(4).fill(["/api/files", { projectId: target, path: folder, view: "desktop-listed", name_query: "read" }]));
});

test("canonical PCM WAVE accounts for pad and rejects nonmatching audio structure", async () => {
    const { pcmWav } = await import("../../web/public/desktop/audio.js");
    const pcm8 = Buffer.from("524946462800000057415645666d74201000000001000100401f0000401f0000010008006461746103000000807f8000", "hex");
    const pcm16 = Buffer.from("524946462800000057415645666d74201000000001000200401f0000007d000004001000646174610400000000000000", "hex");
    assert.deepEqual(pcmWav(pcm8), { bits: 8, seconds: 3 / 8000 });
    assert.deepEqual(pcmWav(pcm16), { bits: 16, seconds: 1 / 8000 });
    assert.equal(pcmWav(pcm8.subarray(0, -1)), null);
    for (const [offset, value] of [[4, 39], [20, 7], [22, 2], [28, 0], [32, 4], [34, 24], [36, 0], [40, 0], [47, 1]]) {
        const invalid = Buffer.from(pcm8);
        invalid[offset] = value;
        assert.equal(pcmWav(invalid), null, `Unexpected PCM format byte at ${offset}`);
    }
});

test("the server storage entry point binds the existing Console gate before resolving a root", async () => {
    const fs = require("node:fs");
    const os = require("node:os");
    const path = require("node:path");
    const service = require("../../web/server/services/project-file-storage");
    assert.deepEqual(Object.keys(service), ["consoleFileStorageForRequest"], "there is no raw storage-service opener");
    const open = service.consoleFileStorageForRequest;
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "console-request-storage-"));
    try {
        const project = path.join(root, "exact"), fallback = path.join(root, "legacy");
        fs.mkdirSync(project);
        fs.mkdirSync(fallback);
        fs.writeFileSync(path.join(project, "exact.txt"), "Exact fixture");
        fs.writeFileSync(path.join(fallback, "legacy.txt"), "Legacy fixture");
        const resolved = [], responses = [];
        let enabled = false;
        let checks = 0;
        const shared = { runtime: { settings: { get(key) { return key === "CONSOLE_FILE_MANAGER_ENABLED" && enabled; } } },
            projectRoot(id) {
                resolved.push(id);
                if (id === "exact-fixture") return project;
                if (id == null) return fallback;
                throw Object.assign(new Error("Missing project fixture."), { status: 404 });
            } };
        const res = { writeHead(status) { responses.push(status); }, end() {} };
        const request = refuse => ({ requireAdmin() { checks++; return refuse; }, res });
        assert.equal(open(shared, request(true)), null);
        assert.equal(open(shared, request(undefined)), null, "an unchecked result cannot issue an interface");
        assert.equal(open(shared, request(false)), null);
        assert.deepEqual(responses, [403]);
        assert.deepEqual(resolved, [], "permission and feature checks happen before any root lookup");
        enabled = true;
        const operator = open(shared, request(false));
        assert.ok(Object.isFrozen(operator));
        assert.deepEqual(Object.keys(operator).sort(), ["audited", "list", "search"]);
        assert.throws(() => operator.list(null, ".", { reviewed: true }), { status: 400 });
        assert.throws(() => operator.search(null, ".", "fixture"), { status: 400 });
        await assert.rejects(operator.audited("exact-fixture", "unsupported", () => assert.fail("unexpected operation")), { status: 403 });
        assert.deepEqual(resolved, []);
        assert.deepEqual((await operator.list("exact-fixture", ".", { reviewed: true })).entries.map(item => item.name), ["exact.txt"]);
        assert.throws(() => operator.list("missing-fixture", ".", { reviewed: true }), { status: 404 });
        assert.deepEqual((await operator.list(null, ".")).entries.map(item => item.name), ["legacy.txt"]);
        assert.deepEqual(resolved, ["exact-fixture", "missing-fixture", null], "a missing explicit project never falls back to the legacy root");
        assert.equal(checks, 4);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
