"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { EventEmitter } = require("node:events");
const { createHmac } = require("node:crypto");
const { Readable, PassThrough } = require("node:stream");
const { setTimeout: sleep } = require("node:timers/promises");
const { test } = require("node:test");
const { readBody, readBytes } = require("../../web/server/RequestBody");
const { SseHub } = require("../../web/server/SseHub");
const ConsoleSessions = require("../../web/server/ConsoleSessions");
const { moduleGraph, styleBundle } = require("../../web/server/console/static-cache");

function scratch(t) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "audit-io-"));
    t.after(() => fs.rmSync(root, { force: true, recursive: true }));
    return root;
}

test("release caches graph and CSS without stats; development notices new assets", async t => {
    const root = scratch(t);
    fs.mkdirSync(path.join(root, "styles"));
    fs.mkdirSync(path.join(root, "icons"));
    const file = (name, body) => fs.writeFileSync(path.join(root, name), body);
    file("index.html", '<link rel="stylesheet" href="/styles/a.css">');
    file("styles/a.css", 'body { background: url(../icons/a.svg); }');
    file("main.js", 'import "./one.js";');
    file("one.js", "export const one = 1;");
    const stat = fs.promises.stat;
    let stats = 0;
    t.mock.method(fs.promises, "stat", (...args) => { stats++; return stat(...args); });
    const options = { immutable: true };
    const [first, duplicate] = await Promise.all([moduleGraph(root, "/main.js", options), moduleGraph(root, "/main.js", options)]);
    assert.equal(first, duplicate);
    const css = await styleBundle(root, "/styles/bundle/console.css", options);
    assert.match(css.body.toString(), /\.\.\/\.\.\/icons\/a\.svg/);
    assert.equal(stats, 4);
    for (let i = 0; i < 20; i++) {
        assert.equal(await moduleGraph(root, "/main.js", options), first);
        assert.equal(await styleBundle(root, "/styles/bundle/console.css", options), css);
    }
    assert.equal(stats, 4);
    file("styles/a.css", "body { color: navy; }");
    file("main.js", 'import "./one.js";\nimport "./new.js";');
    file("new.js", "export const fresh = true;");
    assert.deepEqual(await moduleGraph(root, "/main.js", { immutable: false }), ["/main.js", "/one.js", "/new.js"]);
    assert.notEqual((await styleBundle(root, "/styles/bundle/console.css", { immutable: false })).etag, css.etag);
});

test("raw and JSON share bytes, not shape; abort and limit clean up listeners", async () => {
    const body = Buffer.from('{"task":"سلام ☃"}');
    const [first, second] = [body.subarray(0, 10), body.subarray(10)];
    const sign = input => createHmac("sha256", "local-fixture").update(input).digest("hex");
    const reader = () => Readable.from([first, second]);
    const raw = await readBytes(reader(), { maxBytes: body.length });
    assert.deepEqual(raw, body);
    assert.equal(sign(raw), sign(body));
    assert.deepEqual(await readBody(reader()), { task: "سلام ☃" });
    assert.deepEqual(await readBody(Readable.from([])), {});
    const limited = reader();
    await assert.rejects(readBytes(limited, { maxBytes: 4, tooLargeStatus: 413 }), { status: 413 });
    assert.equal(limited.destroyed, true);
    const aborted = new PassThrough();
    const reading = readBody(aborted);
    aborted.write(first);
    aborted.emit("aborted");
    await assert.rejects(reading, /aborted/);
    for (const stream of [aborted, limited]) {
        for (const name of ["data", "end", "error", "aborted", "close"]) assert.equal(stream.listenerCount(name), 0);
    }
    aborted.destroy();
});

function socket() {
    return Object.assign(new EventEmitter(), {
        chunks: [], writableLength: 0, headers: null, status: null, destroyed: false,
        writeHead(status, headers) { this.status = status; this.headers = headers; },
        write(chunk) { this.chunks.push(chunk); },
        end(chunk) { if (chunk) this.write(chunk); this.emit("close"); },
        destroy() { this.destroyed = true; this.emit("close"); }
    });
}

test("SSE shares one timer and serialized authorized identity, with distinct replay IDs and logout", async t => {
    const hub = new SseHub({ keepAliveMs: 10, maxClients: 6, maxPerPrincipal: 2 });
    t.after(() => hub.close());
    const sessions = new ConsoleSessions({ max: () => 10, ttlMs: () => 30_000 });
    t.after(() => sessions.close());
    const session = sessions.issue({});
    const add = (projectId, tag, principal) => {
        const res = socket();
        const req = { consoleStreamPrincipal: () => principal,
            ...(projectId === "a" ? { trackConsoleStream: close => sessions.track(session.id, close) } : {}) };
        hub.attach(req, res, { res, projectId }, { type: "snapshot", snapshot: { config_tag: tag, events: [{ seq: 1 }] } });
        return res;
    };
    const one = add("a", "abcd", "first");
    const timer = hub.timer;
    const two = add("a", "1234", "first");
    const rejected = add("a", "1234", "first");
    const other = add("b", "4321", "second");
    assert.equal(rejected.status, 429);
    assert.equal(hub.timer, timer);
    let conversions = 0;
    const event = { type: "fixture", seq: 4, audience: "a", toJSON() { conversions++; return { type: this.type, seq: this.seq, msg: "fixture" }; } };
    hub.broadcast(event, (value, client) => value.audience === client.projectId ? value : null);
    assert.equal(conversions, 1);
    assert.match(one.chunks.at(-1), /\.4\.abcd/);
    assert.match(two.chunks.at(-1), /\.4\.1234/);
    assert.equal(other.chunks.length, 1);
    hub.broadcast(event, (value, c) => ({ seq: value.seq, type: value.type, project: c.projectId }));
    assert.match(other.chunks.at(-1), /"project":"b"/);
    assert.doesNotMatch(other.chunks.at(-1), /"project":"a"/);
    assert.equal(sessions.revoke(session.id), true);
    assert.equal(one.destroyed && two.destroyed, true);
    assert.equal(hub.size(), 1);
    await sleep(32);
    assert.ok(other.chunks.includes(": ping\n\n"));
    other.emit("close");
    assert.equal(hub.timer, null);
});

test("SSE enforces backlog budgets without dropping a healthy authorized peer", () => {
    const hub = new SseHub({ maxBufferedBytes: 64, maxTotalBufferedBytes: 100, maxClients: 3 });
    const healthy = socket(), slow = socket(), another = socket(), refused = socket();
    const attach = res => hub.attach({}, res, { res }, { type: "snapshot" });
    for (const res of [healthy, slow, another, refused]) attach(res);
    assert.equal(refused.status, 429);
    slow.write = () => { slow.writableLength += 55; };
    another.write = () => { another.writableLength += 55; };
    hub.broadcast({ type: "fixture", seq: 2 });
    assert.equal(another.destroyed, true);
    assert.equal(slow.destroyed, false);
    hub.broadcast({ type: "fixture", seq: 3 });
    assert.equal(slow.destroyed, true);
    assert.equal(healthy.destroyed, false);
    assert.match(healthy.chunks.at(-1), /\.3\.-/);
    hub.close();
});
