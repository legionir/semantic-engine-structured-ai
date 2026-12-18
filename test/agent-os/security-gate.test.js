"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { once } = require("node:events");
const { createHash } = require("node:crypto");
const { bootApp } = require("../../ci/visual/harness");
const { terminalFixture } = require("../../ci/visual/agent-os-terminal");
const { checkProjectFileCapabilities } = require("./fixtures/project-file-capability-gate");
const sourceRoot = fs.realpathSync(path.join(__dirname, "../.."));
assert.ok(process.argv.length <= 3, "Supply at most one audited private distribution path.");
const distribution = process.argv[2] ? fs.realpathSync(process.argv[2]) : sourceRoot;
assert.ok(!process.argv[2] || distribution !== sourceRoot, "Pass a separate distribution, not the source checkout.");
function component(relative) {
    const located = fs.realpathSync(path.join(distribution, relative));
    assert.ok(located.startsWith(distribution + path.sep), "Fixture module must come from the chosen distribution.");
    return require(located);
}
const catalog = component("agent/os/Catalog.js");
const producer = component("docs/agent-os/example-service.json");
const consumer = component("docs/agent-os/example-service-card.json");

const admin = "test-security-gate-master-fixture";
const limited = "test-security-gate-single-project-fixture";
const first = "prj-security-boundary-a";
const second = "prj-security-boundary-b";
const localMarker = "private-sibling-fixture-marker";
const cases = [];
const test = (name, run) => cases.push({ name, run });

function getResponse(base) {
    return function call(route, { token = admin, method = "GET", input, bytes, headers: extra, signal = AbortSignal.timeout(5000) } = {}) {
        const headers = { ...extra };
        if (token) headers.authorization = `Bearer ${token}`;
        if (input !== undefined) headers["content-type"] = "application/json";
        return fetch(base + route, { method, headers, body: bytes ?? (input === undefined ? undefined : JSON.stringify(input)), signal });
    };
}

async function expect(response, status) {
    const result = await response;
    const body = await result.json();
    assert.equal(result.status, status, JSON.stringify(body));
    return body;
}

test("a project reader cannot read another project or operator-only projections", async ({ call }) => {
    const own = await expect(call(`/api/projects/${first}/desktop-summary`, { token: limited }), 200);
    assert.equal(own.project_id, first);
    for (const route of ["desktop-summary", "configuration-summary", "jobs", "agents", "memory-summary"]) {
        const blocked = await expect(call(`/api/projects/${second}/${route}`, { token: limited }), 403);
        assert.doesNotMatch(JSON.stringify(blocked), /private-sibling-fixture-marker/);
    }
    for (const route of ["cards", "system", "package-history", "validation-status", "notes", "owner-desktop"]) {
        await expect(call(`/api/agent-os/v1/${route}`, { token: null }), 401);
        await expect(call(`/api/agent-os/v1/${route}`, { token: limited }), 403);
    }
});

test("the card API withholds static provider text until the existing exact grant", async ({ call, store }) => {
    const credentialless = `/api/agent-os/v1/cards?${new URLSearchParams({ q: consumer.id })}`;
    const load = () => expect(call(credentialless), 200);
    const expected = { id: consumer.id, name: consumer.name, version: consumer.version, body: null, status: "access-required" };
    assert.deepEqual((await load()).cards, [expected]);
    assert.equal(catalog.serviceAccess(store, consumer, true, { actor: "fixture", correlationId: "fixture-authorized-control" }), "granted");
    const allowed = (await load()).cards[0];
    assert.equal(allowed.status, "installed");
    assert.equal(allowed.body, producer.view.body);
    assert.equal(catalog.serviceAccess(store, consumer, false, { actor: "fixture", correlationId: "fixture-revoke" }), "revoked");
    assert.deepEqual((await load()).cards, [expected]);
});

test("the existing file preview refuses a disposable sibling outside the selected project", async ({ call, roots }) => {
    const safe = "/api/files/content?" + new URLSearchParams({ projectId: first, path: "memo.txt", encoding: "utf8-strict" });
    assert.equal((await expect(call(safe), 200)).content, "authorized fixture text");
    await expect(call(safe, { token: limited }), 403);
    const otherFile = path.join(roots[1], "memo.txt");
    const bodyBefore = fs.readFileSync(otherFile);
    const outside = path.relative(roots[0], otherFile).split(path.sep).join("/");
    const read = "/api/files/content?" + new URLSearchParams({ projectId: first, path: outside, encoding: "utf8-strict" });
    const denied = await expect(call(read), 400);
    const refused = await expect(call("/api/files/content", { method: "PUT", input: { projectId: first, path: outside, content: "denied fixture write" } }), 400);
    for (const result of [denied, refused]) {
        assert.match(result.error, /outside file manager root|escapes the file manager root/);
        assert.doesNotMatch(JSON.stringify(result), /private-sibling-fixture-marker/);
        assert.ok(!JSON.stringify(result).includes(path.dirname(roots[1])));
    }
    assert.deepEqual(fs.readFileSync(otherFile), bodyBefore);
});

test("all Console file capabilities retain the admin and flag gate and content operations have redacted audit", async ({ call, roots }) =>
    checkProjectFileCapabilities({ call, expect, project: first, root: roots[0], sibling: roots[1], scoped: limited, admin }));

function replaceFixture(file, content) {
    const stage = `${file}.replacement`;
    fs.writeFileSync(stage, content, { flag: "wx" });
    fs.renameSync(stage, file);
}

test("a reviewed file copy never uses the same name from another project or a changed revision", async ({ call, roots }) => {
    const name = "selected copy.bin";
    const target = path.join(roots[0], name), sibling = path.join(roots[1], name);
    const original = Buffer.from([0, 1, 2, 3]), updated = Buffer.from([0, 4, 5, 6]), other = Buffer.from([0, 7, 8, 9]);
    fs.writeFileSync(target, original);
    fs.writeFileSync(sibling, other);
    const listing = (projectId, view) => `/api/files?${new URLSearchParams({ projectId, path: ".", ...(view ? { view } : {}) })}`;
    const choose = async projectId => (await expect(call(listing(projectId, "desktop-listed")), 200)).entries.find(row => row.name === name).revision;
    const copy = (projectId, revision, token) => call(`/api/files/download?${new URLSearchParams({ projectId, path: name, expected_revision: revision })}`, { token });
    const listed = await choose(first);
    assert.match(listed, /^[a-f0-9]{64}$/);
    assert.notEqual(listed, await choose(second));
    assert.equal((await expect(call(listing(first)), 200)).entries.find(row => row.name === name).revision, undefined);
    await expect(call(listing(first, "desktop-listed"), { token: limited }), 403);
    await expect(copy(first, listed, limited), 403);
    await expect(copy(second, listed), 409);
    await expect(copy(first, "wrong"), 400);
    await expect(copy("", listed), 400);
    await expect(copy("prj-not-present-file-fixture", listed), 404);
    const good = await copy(first, listed);
    assert.equal(good.status, 200);
    assert.equal(good.headers.get("cache-control"), "no-store");
    assert.deepEqual(Buffer.from(await good.arrayBuffer()), original);
    const previewQuery = new URLSearchParams({ projectId: first, path: name, expected_revision: listed, view: "desktop-preview" });
    const binaryPreview = await call(`/api/files/download?${previewQuery}`);
    assert.equal(binaryPreview.status, 200);
    assert.equal(binaryPreview.headers.get("x-agent-os-preview-sha256"), createHash("sha256").update(original).digest("hex"));
    assert.deepEqual(Buffer.from(await binaryPreview.arrayBuffer()), original);
    await expect(call(`/api/files/download?${previewQuery}`, { token: limited }), 403);
    previewQuery.delete("expected_revision");
    await expect(call(`/api/files/download?${previewQuery}`), 400);
    replaceFixture(target, updated);
    const stale = await expect(copy(first, listed), 409);
    assert.match(stale.error, /Refresh/);
    const current = await choose(first);
    assert.notEqual(current, listed);
    const currentCopy = new URLSearchParams({ projectId: first, path: name, expected_revision: current });
    const priorHash = createHash("sha256").update(original).digest("hex");
    await expect(call(`/api/files/download?${currentCopy}`, { headers: { "x-agent-os-preview-sha256": priorHash } }), 409);
    assert.deepEqual(Buffer.from(await (await copy(first, current)).arrayBuffer()), updated);
    assert.deepEqual(fs.readFileSync(sibling), other);
    const legacy = await call(`/api/files/download?${new URLSearchParams({ projectId: first, path: name })}`);
    assert.equal(legacy.status, 200);
    assert.deepEqual(Buffer.from(await legacy.arrayBuffer()), updated);
    fs.truncateSync(target, 4 * 1024 * 1024 + 1);
    await expect(copy(first, await choose(first)), 413);
});

test("guarded text preview refuses an old revision and preserves strict UTF-8 and admin checks", async ({ call, roots }) => {
    const name = "guarded notes.txt", target = path.join(roots[0], name);
    const list = `/api/files?${new URLSearchParams({ projectId: first, path: ".", view: "desktop-listed" })}`;
    const revision = async () => (await expect(call(list), 200)).entries.find(row => row.name === name).revision;
    const preview = (expected, token) => call(`/api/files/content?${new URLSearchParams({ projectId: first, path: name, expected_revision: expected, encoding: "utf8-strict" })}`, { token });
    fs.writeFileSync(target, "Original fixture content");
    const old = await revision();
    const original = await expect(preview(old), 200);
    assert.equal(original.content, "Original fixture content");
    assert.equal(original.textSha256, createHash("sha256").update(original.content).digest("hex"));
    await expect(preview(old, limited), 403);
    replaceFixture(target, "Modified fixture content");
    const changed = await expect(preview(old), 409);
    assert.doesNotMatch(JSON.stringify(changed), /Modified fixture content/);
    const currentRev = await revision();
    const current = await expect(preview(currentRev), 200);
    assert.equal(current.content, "Modified fixture content");
    assert.notEqual(current.textSha256, original.textSha256);
    const read = (digest, expected = currentRev, token) => call(`/api/files/download?${new URLSearchParams({ projectId: first, path: name, ...(expected ? { expected_revision: expected } : {}) })}`,
        { token, headers: { "x-agent-os-text-sha256": digest } });
    const wrongBytes = await expect(read(original.textSha256), 409);
    assert.doesNotMatch(JSON.stringify(wrongBytes), /Modified fixture content/);
    assert.equal(await (await read(current.textSha256)).text(), current.content);
    await expect(read(current.textSha256, null), 400);
    await expect(read(current.textSha256, currentRev, limited), 403);
    fs.writeFileSync(target, Buffer.from([255, 128]));
    const unsupported = await expect(preview(await revision()), 200);
    assert.equal(unsupported.content, null);
    assert.equal(unsupported.unsupported_encoding, true);
    assert.equal(unsupported.textSha256, undefined);
    const withMark = Buffer.from("\uFEFFFixture café\r\n");
    replaceFixture(target, withMark);
    const marked = await expect(preview(await revision()), 200);
    assert.equal(marked.textSha256, createHash("sha256").update(withMark).digest("hex"));
    assert.equal(marked.content, withMark.toString("utf8"));
    fs.truncateSync(target, 256 * 1024 + 1);
    await expect(preview(await revision()), 413);
});

test("a reviewed permanent deletion is scoped to the listed item identity", async ({ call, roots }) => {
    const name = "delete control.txt";
    const selected = path.join(roots[0], name), sibling = path.join(roots[1], name);
    const fixed = 1_000_000_000;
    fs.writeFileSync(selected, "Fixture A");
    fs.utimesSync(selected, fixed, fixed);
    fs.writeFileSync(sibling, "Fixture Z");
    const list = async projectId => (await expect(call(`/api/files?${new URLSearchParams({ projectId, view: "console-delete" })}`), 200)).entries.find(item => item.name === name);
    const perform = (projectId, entry, token) => call(`/api/files?${new URLSearchParams({ projectId, path: name,
        expected_mtime_ms: entry.mtime_ms, expected_type: entry.type, expected_delete_revision: entry.deletionRevision })}`, { method: "DELETE", token });
    const old = await list(first);
    assert.match(old.deletionRevision, /^[a-f0-9]{64}$/);
    await expect(perform(first, old, limited), 403);
    assert.notEqual((await list(second)).deletionRevision, old.deletionRevision);
    await expect(perform(second, old), 409);
    const originalStamp = fs.statSync(selected, { bigint: true });
    const replacement = `${selected}.replacement`;
    fs.writeFileSync(replacement, "Fixture B", { flag: "wx" });
    fs.utimesSync(replacement, fixed, fixed);
    fs.renameSync(replacement, selected);
    const updated = await list(first);
    assert.equal(fs.statSync(selected, { bigint: true }).mtimeNs, originalStamp.mtimeNs);
    assert.equal(updated.mtime_ms, old.mtime_ms);
    assert.equal(updated.size, old.size);
    assert.notEqual(updated.deletionRevision, old.deletionRevision);
    await expect(perform(first, old), 409);
    assert.equal(fs.readFileSync(selected, "utf8"), "Fixture B");
    await expect(perform(first, { ...updated, deletionRevision: "fixture-invalid" }), 400);
    await expect(perform(first, updated), 200);
    assert.equal(fs.existsSync(selected), false);
    const legacy = "legacy-delete-control.txt";
    fs.writeFileSync(path.join(roots[0], legacy), "Legacy fixture");
    await expect(call(`/api/files?${new URLSearchParams({ projectId: first, path: legacy })}`, { method: "DELETE" }), 200);
    assert.equal(fs.existsSync(path.join(roots[0], legacy)), false);
    assert.equal(fs.readFileSync(sibling, "utf8"), "Fixture Z");
});

test("reviewed upload independently checks the selected overwrite before and after staging", async ({ call, roots }) => {
    const { FileManager } = component("web/server/console/file-manager.js");
    const name = "replace control.bin", target = path.join(roots[0], name), foreign = path.join(roots[1], name);
    const old = Buffer.from("fixture-a"), newer = Buffer.from("fixture-b"), rival = Buffer.from("fixture-c");
    const payload = Buffer.from([0, 100, 255]);
    fs.writeFileSync(target, old);
    fs.writeFileSync(foreign, rival);
    const send = (projectId, revision, token) => call(`/api/files/upload?${new URLSearchParams({ projectId, path: name, review_upload: "1",
        ...(revision !== undefined ? { overwrite: "1", expected_upload_revision: revision } : {}) })}`, { method: "PUT", bytes: payload, token });
    const collision = await expect(send(first), 409);
    assert.equal(collision.exists, true);
    assert.match(collision.uploadRevision, /^[a-f0-9]{64}$/);
    assert.deepEqual(fs.readFileSync(target), old);
    await expect(send(first, collision.uploadRevision, limited), 403);
    await expect(send(second, collision.uploadRevision), 409);
    await expect(send(first, "malformed"), 400);
    const missing = new URLSearchParams({ projectId: first, path: name, review_upload: "1", overwrite: "1" });
    await expect(call(`/api/files/upload?${missing}`, { method: "PUT", bytes: payload }), 400);
    const storage = new FileManager({ root: roots[0] });
    async function* stream() {
        yield payload.subarray(0, 1);
        replaceFixture(target, newer);
        yield payload.subarray(1);
    }
    await assert.rejects(storage.upload(name, stream(), { overwrite: true, review: { projectId: first, expected: collision.uploadRevision } }),
        error => error.status === 409 && /destination changed/.test(error.message));
    assert.deepEqual(fs.readFileSync(target), newer);
    assert.deepEqual(fs.readFileSync(foreign), rival);
    assert.ok(fs.readdirSync(roots[0]).every(name => !name.startsWith(".file-stage-")));
    const stale = await expect(send(first, collision.uploadRevision), 409);
    assert.equal(stale.uploadRevision, undefined, "force a fresh collision review rather than retrying automatically");
    const current = await expect(send(first), 409);
    assert.notEqual(current.uploadRevision, collision.uploadRevision);
    await expect(send(first, current.uploadRevision), 200);
    assert.deepEqual(fs.readFileSync(target), payload);
    assert.deepEqual(fs.readFileSync(foreign), rival);
    const legacy = new URLSearchParams({ projectId: first, path: name, overwrite: "1" });
    await expect(call(`/api/files/upload?${legacy}`, { method: "PUT", bytes: old }), 200);
    assert.deepEqual(fs.readFileSync(target), old);
});

test("Console editor conflict review cannot replace a second revision under the same path", async ({ call, roots }) => {
    const name = "guarded editor.txt";
    const file = path.join(roots[0], name), sibling = path.join(roots[1], name);
    fs.writeFileSync(file, "alpha\r\n");
    fs.writeFileSync(sibling, "other\r\n");
    const read = projectId => call(`/api/files/content?${new URLSearchParams({ projectId, path: name, view: "console-editor" })}`);
    const write = (projectId, revision, token) => call("/api/files/content", { method: "PUT", token,
        input: { projectId, path: name, content: "\uFEFFmine\r\n", expected_edit_revision: revision } });
    const opened = await expect(read(first), 200);
    assert.match(opened.editRevision, /^[a-f0-9]{64}$/);
    await expect(write(first, opened.editRevision, limited), 403);
    await expect(write(second, opened.editRevision), 409);
    replaceFixture(file, "bravo\r\n");
    const firstReview = await expect(write(first, opened.editRevision), 409);
    assert.notEqual(firstReview.currentEditRevision, opened.editRevision);
    assert.deepEqual(firstReview.currentTextExcerpt, { text: "bravo\r\n", truncated: false });
    replaceFixture(file, "delta\r\n");
    const secondReview = await expect(write(first, firstReview.currentEditRevision), 409);
    assert.notEqual(secondReview.currentEditRevision, firstReview.currentEditRevision);
    assert.equal(fs.readFileSync(file, "utf8"), "delta\r\n");
    const { FileManager } = component("web/server/console/file-manager.js");
    const { writeEditor } = component("web/server/console/reviewed-text-edit.js");
    const files = new FileManager({ root: roots[0] });
    const stage = files.stage.bind(files);
    files.stage = parent => {
        const prepared = stage(parent);
        replaceFixture(file, "third\r\n");
        return prepared;
    };
    await assert.rejects(writeEditor(files, first, name, "must not save", secondReview.currentEditRevision), { status: 409 });
    assert.equal(fs.readFileSync(file, "utf8"), "third\r\n");
    assert.ok(fs.readdirSync(roots[0]).every(name => !name.startsWith(".file-stage-")));
    const latest = await expect(read(first), 200);
    const saved = await expect(write(first, latest.editRevision), 200);
    assert.equal(saved.entry.editRevision, (await expect(read(first), 200)).editRevision);
    assert.deepEqual(fs.readFileSync(file), Buffer.from("\uFEFFmine\r\n"));
    assert.equal(fs.readFileSync(sibling, "utf8"), "other\r\n");
    const boundary = "x".repeat(2047);
    fs.writeFileSync(file, `${boundary}🙂trailing fixture`);
    const bounded = await expect(write(first, saved.entry.editRevision), 409);
    assert.deepEqual(bounded.currentTextExcerpt, { text: boundary, truncated: true });
    fs.writeFileSync(file, Buffer.from([0, 129, 0]));
    const binary = await expect(write(first, saved.entry.editRevision), 409);
    assert.equal(binary.currentEditRevision, undefined);
    assert.equal(binary.currentTextExcerpt, undefined);
    assert.deepEqual(fs.readFileSync(file), Buffer.from([0, 129, 0]));
    fs.unlinkSync(file);
    const missing = await expect(write(first, saved.entry.editRevision), 409);
    assert.equal(missing.currentEditRevision, undefined);
    assert.ok(!fs.existsSync(file));
});

test("large folder enumeration stops at one lookahead and closes its directory handle", async ({ roots }) => {
    const { FileManager } = component("web/server/console/file-manager.js");
    const root = fs.mkdtempSync(path.join(roots[0], "bounded listing café-"));
    for (let index = 0; index < 200; index++) fs.writeFileSync(path.join(root, `row-${index}.txt`), "fixture");
    const opendir = fs.promises.opendir;
    const lstat = fs.promises.lstat;
    let read = 0, checked = 0, released = 0, fail = false;
    fs.promises.opendir = async function (target, ...args) {
        const directory = await opendir.call(this, target, ...args);
        return { async *[Symbol.asyncIterator]() {
            try { for await (const entry of directory) { read++; yield entry; } }
            finally { released++; }
        } };
    };
    fs.promises.lstat = function (target, ...args) {
        if (path.dirname(target) === root) {
            checked++;
            if (fail) return Promise.reject(Object.assign(new Error("disposable metadata failure"), { code: "EACCES" }));
        }
        return lstat.call(this, target, ...args);
    };
    try {
        const files = new FileManager({ root, listMax: () => 5 });
        for (const options of [{}, { copyProject: first }, { deleteProject: first }]) {
            read = 0; checked = 0; released = 0;
            const listed = await files.list(".", options);
            assert.equal(listed.entries.length, 5);
            assert.equal(listed.truncated, true);
            assert.deepEqual([read, checked, released], [6, 5, 1]);
            if (options.copyProject) assert.ok(listed.entries.every(row => /^[a-f0-9]{64}$/.test(row.revision)));
            if (options.deleteProject) assert.ok(listed.entries.every(row => /^[a-f0-9]{64}$/.test(row.deletionRevision)));
        }
        read = 0; checked = 0; released = 0;
        const exact = await new FileManager({ root, listMax: () => 200 }).list(".");
        assert.equal(exact.entries.length, 200);
        assert.equal(exact.truncated, false);
        assert.deepEqual([read, checked, released], [200, 200, 1]);
        read = 0; checked = 0; released = 0; fail = true;
        await assert.rejects(files.list("."), { status: 403 });
        assert.deepEqual([read, checked, released], [1, 1, 1]);
    } finally {
        fs.promises.opendir = opendir;
        fs.promises.lstat = lstat;
    }
});

test("explicit filename search is bounded and does not follow links or search sibling projects", async ({ call, roots }) => {
    const dir = "literal filename search";
    const left = path.join(roots[0], dir), right = path.join(roots[1], dir);
    fs.mkdirSync(left); fs.mkdirSync(right);
    fs.writeFileSync(path.join(left, "Alpha café notes.txt"), "Fixture text A");
    fs.writeFileSync(path.join(right, "Sibling café notes.txt"), "Fixture text B");
    fs.mkdirSync(path.join(left, "Nested"));
    fs.writeFileSync(path.join(left, "Nested", "Nested café notes.txt"), "Not searched by the selected folder");
    if (process.platform !== "win32") fs.symlinkSync(path.join(right, "Sibling café notes.txt"), path.join(left, "Linked café.txt"));
    const params = (projectId, folder, search) => `/api/files?${new URLSearchParams({ view: "desktop-listed", projectId, path: folder, name_query: search })}`;
    const term = "CAFE\u0301";
    const response = await call(params(first, dir, term));
    assert.equal(response.headers.get("cache-control"), "no-store");
    const match = await expect(Promise.resolve(response), 200);
    assert.deepEqual(match.entries.map(row => row.name), ["Alpha café notes.txt"]);
    const [row] = match.entries;
    assert.match(row.revision, /^[a-f0-9]{64}$/);
    assert.equal(match.path, dir);
    assert.equal(match.root, undefined);
    assert.doesNotMatch(JSON.stringify(match), /Fixture text|Sibling café|Nested café|Linked café/);
    const read = `/api/files/content?${new URLSearchParams({ projectId: first, path: row.path, expected_revision: row.revision })}`;
    assert.equal((await expect(call(read), 200)).content, "Fixture text A");
    await expect(call(params(first, dir, term), { token: limited }), 403);
    await expect(call(params(first, dir, term) + "&name_query=again"), 400);
    await expect(call(params(first, "../", term)), 400);
    await expect(call(params(first, "missing", term)), 404);
    await expect(call(params(first, dir, " ")), 400);
    if (process.platform !== "win32") {
        fs.symlinkSync(path.join(left, "Nested"), path.join(left, "Alias"));
        await expect(call(params(first, `${dir}/Alias`, term)), 404);
    }
    for (let index = 0; index < 124; index++) fs.writeFileSync(path.join(left, `bounded-${index}.txt`), "Fixture");
    const counted = await expect(call(params(first, dir, "bounded-")), 200);
    assert.deepEqual([counted.entries.length, counted.truncated], [120, true]);
    const { searchFolder } = component("web/server/console/file-name-search.js");
    const { FileManager } = component("web/server/console/file-manager.js");
    const opendir = fs.promises.opendir;
    let yielded = 0, closed = false;
    fs.promises.opendir = async () => ({ async *[Symbol.asyncIterator]() {
        try { for (let i = 0; i < 10_500; i++) { yielded++; yield { name: `not-a-match-${i}` }; } }
        finally { closed = true; }
    } });
    try {
        const empty = await searchFolder(new FileManager({ root: roots[0] }), first, dir, "absent");
        assert.deepEqual([empty.entries.length, empty.truncated, yielded, closed], [0, true, 10_001, true]);
    } finally { fs.promises.opendir = opendir; }

});

test("closing the local HTTP search stops enumeration and releases the directory", async ({ call, roots }) => {
    const { waitFor } = require("../helpers/wait-for");
    const parent = path.join(roots[0], "disposable slow listing");
    fs.mkdirSync(parent);
    const opendir = fs.promises.opendir;
    let signalOpened;
    const opened = new Promise(resolve => { signalOpened = resolve; });
    const controller = new AbortController();
    let yielded = 0, closed = false;
    fs.promises.opendir = async (target, ...args) => target !== parent ? opendir(target, ...args) : ({ async *[Symbol.asyncIterator]() {
        try {
            signalOpened();
            for (let i = 0; i < 100; i++) {
                // A stand-in for filesystem enumeration that yields to HTTP.
                await new Promise(resolve => setTimeout(resolve, 5));
                yielded++;
                yield { name: `other-${i}` };
            }
        } finally { closed = true; }
    } });
    try {
        const route = `/api/files?${new URLSearchParams({ view: "desktop-listed", projectId: first, path: "disposable slow listing", name_query: "absent" })}`;
        const pending = call(route, { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]) });
        const refused = assert.rejects(pending, { name: "AbortError" });
        await Promise.race([opened, pending.then(() => assert.fail("Search returned before enumeration"))]);
        controller.abort();
        await refused;
        await waitFor(() => closed, { label: "aborted search iterator closed", timeoutMs: 1000 });
        assert.ok(yielded < 100, "the backend stopped iterating instead of scanning the abandoned folder");
    } finally {
        controller.abort();
        fs.promises.opendir = opendir;
    }
});

test("a tagged widget read cannot override the normal private-network refusal", async ({ call }) => {
    let connections = 0;
    const destination = http.createServer((_request, res) => {
        res.writeHead(200, { "content-type": "application/json" }).end('{"fixture":"never needed"}');
    });
    destination.on("connection", () => { connections++; });
    destination.listen(0, "127.0.0.1");
    await once(destination, "listening");
    try {
        const url = `http://127.0.0.1:${destination.address().port}/status`;
        const widget = "/api/dashboard/widgets/private-destination-fixture";
        await expect(call(widget, { method: "PUT", input: { title: "A test widget", source: { url }, fields: [{ label: "Fixture", path: "fixture" }] } }), 200);
        const listing = await expect(call("/api/dashboard?view=desktop-widgets", { token: limited }), 200);
        assert.ok(listing.sections.flatMap(section => section.widgets).some(row => row.id === "private-destination-fixture" && row.source === true));
        assert.ok(!JSON.stringify(listing).includes(url));
        for (const suffix of ["?force=1", "?view=desktop-widgets&force=1"]) {
            const denied = await expect(call(widget + "/data" + suffix, { token: limited }), 200);
            assert.equal(denied.ok, false);
            assert.match(denied.error, /private|loopback/i);
        }
        assert.equal(connections, 0, "the policy must refuse before contacting the harness listener");
    } finally {
        destination.closeAllConnections();
        await new Promise(resolve => destination.close(resolve));
    }
});

test("denied Terminal requests do not reach the no-op process adapter", async ({ call, terminal, roots }) => {
    const input = { projectId: first };
    for (const [token, status] of [[null, 401], [limited, 403]]) {
        await expect(call("/api/terminal", { token, method: "POST", input }), status);
        assert.deepEqual(terminal.starts, []);
    }
    process.env.CONSOLE_TERMINAL_ENABLED = "0";
    await expect(call("/api/terminal", { method: "POST", input }), 403);
    assert.deepEqual(terminal.starts, []);
    process.env.CONSOLE_TERMINAL_ENABLED = "1";
    await expect(call("/api/terminal", { method: "POST", input: { projectId: "prj-missing-terminal-fixture" } }), 404);
    assert.deepEqual(terminal.starts, [], "an unknown exact project cannot fall back to a default shell");
    const { session } = await expect(call("/api/terminal", { method: "POST", input }), 201);
    assert.deepEqual(terminal.starts.map(cwd => path.resolve(cwd)), [path.resolve(roots[0])]);

    const endpoint = `/api/terminal/${session.id}`;
    const guarded = [
        ["GET", "/api/terminal"], ["GET", `${endpoint}/stream`], ["DELETE", endpoint],
        ["POST", `${endpoint}/input`, { data: "fixture input" }], ["POST", `${endpoint}/resize`, { cols: 80, rows: 24 }]
    ];
    try {
        for (const [token, status] of [[null, 401], [limited, 403], [admin, 403]]) {
            if (token === admin) process.env.CONSOLE_TERMINAL_ENABLED = "0";
            for (const [method, route, body] of guarded) await expect(call(route, { method, input: body, token }), status);
        }
    } finally { process.env.CONSOLE_TERMINAL_ENABLED = "1"; }
    const { sessions } = await expect(call("/api/terminal"), 200);
    assert.equal(sessions.find(item => item.id === session.id).attached, 0, "denied streams never attach");
    for (const calls of [terminal.writes, terminal.resizes, terminal.stops]) assert.deepEqual(calls, []);
    await expect(call(endpoint, { method: "DELETE" }), 200);
});

async function main() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "preview security fixture-"));
    const store = path.join(root, "catalog");
    const terminal = terminalFixture();
    let app;
    try {
        Object.assign(process.env, { PROJECTS_ROOT: path.join(root, "projects"), AGENT_OS_DECLARATIVE_CATALOG: store,
            AGENT_OS_ENABLE_NOTES: "1", AGENT_OS_LEGACY_WIDGET_ADAPTER: "1", DASHBOARD_PRIVATE_SOURCES: "0",
            CONSOLE_TERMINAL_ENABLED: "1", CONSOLE_FILE_MANAGER_ENABLED: "1",
            AGENT_CONSOLE_TOKENS: JSON.stringify({ [limited]: { allowedProjects: [first], permissions: ["project:read"] } }) });
        const meta = { actor: "fixture", correlationId: "setup" };
        for (const record of [producer, consumer]) catalog.register(store, record, meta);
        app = await bootApp(admin, { terminal: terminal.options, distribution });
        const call = getResponse(app.base);
        const roots = [];
        for (const [index, id] of [first, second].entries()) {
            const { project } = await expect(call("/api/projects", { method: "POST", input: {
                id, name: `Security fixture ${index}`, folder: `boundary-${index}`, createIfMissing: true, autoStart: false
            } }), 201);
            assert.equal(path.resolve(project.rootPath), path.resolve(root, "projects", `boundary-${index}`, "files"));
            fs.writeFileSync(path.join(project.rootPath, "memo.txt"), index === 0 ? "authorized fixture text" : localMarker);
            roots.push(project.rootPath);
        }
        let passed = 0;
        for (const { name, run } of cases) {
            try { await run({ call, roots, terminal, store }); passed++; console.log(`  ok   ${name}`); }
            catch (error) { console.error(`  FAIL ${name}\n${error.stack}`); }
        }
        console.log(`${passed}/${cases.length} passed (${distribution === sourceRoot ? "checkout security gate" : "exact distribution security gate"})`);
        process.exitCode = passed === cases.length ? 0 : 1;
    } finally {
        await app?.close();
        fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
    }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
