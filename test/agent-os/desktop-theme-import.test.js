"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { test } = require("node:test");
const { packFile, inspectFile, previewFile } = require("../../agent/os/theme/Archive");
const { reviewFile } = require("../../agent/os/theme/ImportReview");
const Appearance = require("../../agent/os/theme/Appearance");
const { Store } = Appearance;
const { fixture, glass, neutral } = require("./fixtures/theme");

const cli = path.resolve(__dirname, "../../bin/agent-os-theme.js");
function setup(t) {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "theme-import-")));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    return (...segments) => path.join(root, ...segments);
}

function command(home, ...args) {
    const child = spawnSync(process.execPath, [cli, ...args], { encoding: "utf8", timeout: 15000,
        env: { ...process.env, AGENT_ENV_FILE: "none", STRUCTURED_AI_DATA_HOME: home } });
    assert.equal(child.status, 0, child.stderr || child.error?.message);
    return JSON.parse(child.stdout);
}

test("CLI packs reproducibly, displays maker attribution and notices, and admits separately from activation", t => {
    const p = setup(t);
    const file = p("glass.aostheme"), receipt = p("owner-review.json"), again = p("another.aostheme");
    const packed = command(p(), "pack-file", glass, file);
    assert.deepEqual(packFile(glass, again), packed);
    assert.deepEqual(fs.readFileSync(again), fs.readFileSync(file));
    assert.throws(() => packFile(glass, again), { code: "EEXIST" });
    const info = command(p(), "inspect-file", file, "--notices");
    assert.equal(info.name, "Agent OS Glass");
    assert.equal(info.author, "Agent OS");
    assert.equal(info.license, "MIT AND CC0-1.0");
    assert.equal(info.notices[0].name, "LICENSES/ASSETS.txt");
    assert.equal(info.notices[0].text, fs.readFileSync(path.join(glass, info.notices[0].name), "utf8"));
    assert.equal(info.fileDigest, packed.fileDigest);
    assert.notEqual(info.fileDigest, info.bundleDigest);
    const recorded = command(p(), "review-file", file, info.fileDigest, "local-review-1", receipt);
    const root = p("agent-os-appearance");
    assert.equal(fs.existsSync(root), false);
    assert.equal(recorded.fileDigest, packed.fileDigest);
    assert.equal(recorded.bundleDigest, packed.bundleDigest);
    if (process.platform !== "win32") assert.equal(fs.statSync(receipt).mode & 0o777, 0o600);
    assert.throws(() => reviewFile(file, info.fileDigest, "different", receipt), { code: "EEXIST" });
    const entry = command(p(), "admit-file", file, info.fileDigest, receipt);
    const state = Store.read(root);
    assert.deepEqual(state.catalog, [entry]);
    assert.deepEqual(entry.importReview, recorded);
    assert.equal(state.audit[0].fileDigest, info.fileDigest);
    assert.deepEqual(state.selections, []);
    const visible = Appearance.snapshot(root, null);
    assert.equal(visible.current, null);
    assert.equal(visible.catalog[0].digest, info.bundleDigest);
    assert.equal(Object.hasOwn(visible.catalog[0], "importReview"), false);
    assert.equal(fs.existsSync(path.join(root, "revisions", info.bundleDigest, "glass.aostheme")), false);
    // The deployed catalog serves pinned validated files, not the inbox file.
    fs.unlinkSync(file);
    const staged = Appearance.preview(root, "owner", null, { revision: state.revision, action: "activate", bundle: info.bundleDigest, overrides: neutral() });
    assert.throws(() => Appearance.change(root, "other", null, { revision: staged.revision, action: "commit", ticket: staged.ticket }), /changed/);
    assert.equal(Appearance.change(root, "owner", null, { revision: staged.revision, action: "commit", ticket: staged.ticket }).current.bundle, info.bundleDigest);
});

test("review and admission reject mismatched files, receipts and duplicates without changing the private store", t => {
    const p = setup(t);
    fixture(p("one"));
    fixture(p("two"), "1.1.0");
    const a = packFile(p("one"), p("a.aostheme")), b = packFile(p("two"), p("b.aostheme"));
    assert.throws(() => reviewFile(p("a.aostheme"), a.bundleDigest, "review-a", p("wrong.json")), /reviewed file digest/);
    const record = reviewFile(p("a.aostheme"), a.fileDigest, "review-a", p("a.json"));
    const root = p("private");
    assert.throws(() => Store.admitFile(p("b.aostheme"), a.fileDigest, p("a.json"), root), /reviewed file digest/);
    assert.throws(() => Store.admitFile(p("b.aostheme"), b.fileDigest, p("a.json"), root), /record does not match/);
    fs.writeFileSync(p("modified.json"), JSON.stringify({ ...record, author: "Changed attribution" }));
    assert.throws(() => Store.admitFile(p("a.aostheme"), a.fileDigest, p("modified.json"), root), /record does not match/);
    assert.equal(fs.existsSync(root), false);
    Store.admitFile(p("a.aostheme"), a.fileDigest, p("a.json"), root);
    const previous = Store.read(root);
    assert.throws(() => Store.admitFile(p("a.aostheme"), a.fileDigest, p("a.json"), root), { code: "OS_THEME_CONFLICT" });
    assert.deepEqual(Store.read(root), previous);
});

test("theme file frame and content checks reject invalid input with no extraction", t => {
    const p = setup(t);
    fixture(p("source"));
    packFile(p("source"), p("theme.aostheme"));
    const original = fs.readFileSync(p("theme.aostheme"));
    const replace = (from, to) => {
        const changed = Buffer.from(original);
        assert.equal(Buffer.byteLength(from), Buffer.byteLength(to));
        assert.notEqual(changed.indexOf(from), -1);
        changed.write(to, changed.indexOf(from));
        return changed;
    };
    const excess = Buffer.from(original);
    excess.writeUInt16BE(65, Buffer.byteLength("AOSTHEME1\n"));
    const cases = [
        [original.subarray(0, original.length - 1), /noncanonical/],
        [Buffer.concat([original, Buffer.from("extra")]), /noncanonical/],
        [replace("AOSTHEME1", "AOSTHEME2"), /noncanonical/],
        [replace("tokens.json", "unknown.bin"), /noncanonical/],
        [excess, /noncanonical/],
        [replace('"schemaVersion":1', '"schemaVersion":2'), /Schema/],
        [replace("compiler v1", "compiler v2"), /canonical output/]
    ];
    for (const [bytes, expected] of cases) {
        fs.writeFileSync(p("bad.aostheme"), bytes);
        assert.throws(() => inspectFile(p("bad.aostheme")), expected);
    }
    fs.linkSync(p("theme.aostheme"), p("duplicate.aostheme"));
    assert.throws(() => inspectFile(p("duplicate.aostheme")), /without links/);
    assert.deepEqual(fs.readdirSync(p()).sort(), ["bad.aostheme", "duplicate.aostheme", "source", "theme.aostheme"]);
});

test("file validation includes embedded asset digests and portable filenames", t => {
    const p = setup(t);
    packFile(glass, p("glass.aostheme"));
    const original = fs.readFileSync(p("glass.aostheme"));
    const edited = Buffer.from(original);
    const png = edited.indexOf(Buffer.from("assets/crystal.png")) + Buffer.byteLength("assets/crystal.png");
    assert.ok(png > Buffer.byteLength("assets/crystal.png"));
    edited[png + 8] ^= 1;
    fs.writeFileSync(p("asset-changed.aostheme"), edited);
    assert.throws(() => inspectFile(p("asset-changed.aostheme")), /Asset content changed/);
    fixture(p("source"));
    fs.mkdirSync(p("source", "LICENSES"));
    fs.writeFileSync(p("source", "LICENSES", "CON.txt"), "Not a portable license filename.");
    assert.throws(() => packFile(p("source"), p("bad.aostheme")), /Unsupported package/);
    assert.equal(fs.existsSync(p("bad.aostheme")), false);
});

test("file preview uses checked in-memory bytes without exposing the package or the private store", async t => {
    const p = setup(t);
    const checked = packFile(glass, p("glass.aostheme"));
    const { server, details } = previewFile(p("glass.aostheme"));
    try {
        await new Promise(resolve => server.once("listening", resolve));
        assert.equal(details.fileDigest, checked.fileDigest);
        fs.unlinkSync(p("glass.aostheme"));
        const base = `http://127.0.0.1:${server.address().port}`;
        const html = await fetch(`${base}/light.html`);
        assert.equal(html.status, 200);
        assert.match(html.headers.get("content-security-policy"), /default-src 'none'/);
        assert.match(await html.text(), /Synthetic data only/);
        const image = await fetch(`${base}/desktop/sky-light.png`);
        assert.equal(image.headers.get("content-type"), "image/png");
        assert.deepEqual(Buffer.from(await image.arrayBuffer()), fs.readFileSync(path.join(glass, "assets/sky-light.png")));
        for (const name of ["glass.aostheme", "manifest.json", "tokens.json", "appearance.json", "api/agent-os/v1/appearance/desktop"]) {
            assert.equal((await fetch(`${base}/${name}`)).status, 404);
        }
    } finally { await new Promise(resolve => server.close(resolve)); }
});
