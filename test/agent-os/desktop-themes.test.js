"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { loadPackage } = require("../../agent/os/theme/Package");
const { compile, verifyCompiled } = require("../../agent/os/theme/Compiler");
const { checkAsset, sha256 } = require("../../agent/os/theme/Assets");
const Maker = require("../../agent/os/theme/Maker");
const app = require("../../agent/os/theme/Appearance");
const { glass, neutral, manifest, fixture } = require("./fixtures/theme");
const { Store } = app;
const owner = "fixture-owner-session";
const alternate = "different-owner-session";
const test = [];
const group = (name, run) => test.push({ name, run });
const start = (root, project, bundle, overrides = neutral()) => app.preview(root, owner, project, { revision: app.snapshot(root, project).revision, action: "activate", bundle, overrides });
const commit = (root, project, { revision, ticket }) => app.change(root, owner, project, { revision, ticket, action: "commit" });
const roll = (root, project) => app.preview(root, owner, project, { revision: app.snapshot(root, project).revision, action: "rollback", bundle: null, overrides: null });

group("closed schema, scope-independent exact digest and canonical CSS", root => {
    const source = path.join(root, "source");
    const built = fixture(source);
    const pkg = loadPackage(source);
    assert.deepEqual(compile(pkg).css, verifyCompiled(pkg).css);
    assert.equal(Maker.check(source).bundleDigest, built.digest);
    const tokenFile = path.join(source, "tokens.json");
    const original = fs.readFileSync(tokenFile);
    fs.writeFileSync(tokenFile, String.raw`{"light":{"accent.decoration":"#000000","accent.\u0064ecoration":"#333333"},"dark":{}}`);
    assert.throws(() => loadPackage(source), /Duplicate JSON key/);
    fs.writeFileSync(tokenFile, original);
    const other = compile(pkg, neutral(), { scope: "/api/agent-os/v1/appearance/project/project-alpha", bundle: built.digest });
    assert.equal(other.id, built.id);
    assert.notEqual(other.mountId, built.mountId);
    assert.throws(() => compile(pkg, { dark: { "surface.panel": "#000000" }, light: {} }), /additional/);
    assert.throws(() => compile(pkg, { dark: { "desktop.wallpaper": "missing" }, light: {} }), /Unknown/);
    fs.appendFileSync(path.join(source, "compiled/theme.css"), "/* changed */");
    assert.throws(() => Maker.check(source), /canonical/);
    assert.throws(() => Store.admit(source, built.digest, "local-1", path.join(root, "store")), /canonical/);
    fs.writeFileSync(path.join(source, "manifest.json"), JSON.stringify({ ...manifest(), themeContract: { min: 1, max: 2 } }));
    assert.throws(() => loadPackage(source), /constant/);
});

group("limits, unsupported content, file links and WOFF2 fail closed", root => {
    const source = path.join(root, "source");
    fixture(source);
    for (const name of ["assets/icon.svg", "theme.js", "LICENSES/LICENSE.md"]) {
        const file = path.join(source, name);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, "unsupported");
        assert.throws(() => loadPackage(source), /Unsupported package/);
        fs.unlinkSync(file);
    }
    const hard = path.join(root, "hard.json");
    fs.linkSync(path.join(source, "tokens.json"), hard);
    assert.throws(() => loadPackage(source), /without links/);
    fs.unlinkSync(hard);
    if (process.platform !== "win32") {
        fs.symlinkSync(path.join(source, "tokens.json"), path.join(source, "assets/theme.png"));
        assert.throws(() => loadPackage(source), /Unsupported package/);
        fs.unlinkSync(path.join(source, "assets/theme.png"));
    }
    fs.writeFileSync(path.join(source, "tokens.json"), Buffer.alloc(17 * 1024));
    assert.throws(() => loadPackage(source), /bounded/);
    const png = fs.readFileSync(path.join(glass, "assets/crystal.png"));
    assert.deepEqual(checkAsset({ id: "icon", path: "assets/icon.png", mediaType: "image/png", bytes: png.length, sha256: sha256(png) }, png), { width: 96, height: 96 });
    png[png.length - 3] ^= 1;
    assert.throws(() => checkAsset({ id: "icon", path: "assets/icon.png", mediaType: "image/png", bytes: png.length, sha256: sha256(png) }, png), /Invalid PNG/);
    const notFont = Buffer.from("not a font");
    assert.throws(() => checkAsset({ id: "font", path: "assets/font.woff2", mediaType: "font/woff2", bytes: notFont.length, sha256: sha256(notFont) }, notFont), /WOFF2/);
});

group("CLI preview and pack expose only checked resources", async root => {
    const source = path.join(root, "source"), packed = path.join(root, "packed");
    const built = fixture(source);
    const cli = path.resolve(__dirname, "../../bin/agent-os-theme.js");
    const result = JSON.parse(execFileSync(process.execPath, [cli, "pack", source, packed], { encoding: "utf8" }));
    assert.equal(result.bundleDigest, built.digest);
    const server = Maker.servePreview(glass);
    await new Promise(resolve => server.once("listening", resolve));
    const url = `http://127.0.0.1:${server.address().port}`;
    try {
        const page = await fetch(`${url}/dark.html`);
        assert.equal(page.status, 200);
        assert.match(await page.text(), /Synthetic data only/);
        assert.match(page.headers.get("content-security-policy"), /default-src 'none'/);
        assert.equal((await fetch(`${url}/desktop/sky-dark.png`)).headers.get("content-type"), "image/png");
        assert.equal((await fetch(`${url}/vendor/fonts/plus-jakarta-sans.woff2`)).status, 200);
        for (const denied of ["/api/projects", "/manifest.json", "/tokens.json"]) assert.equal((await fetch(`${url}${denied}`)).status, 404);
        assert.equal((await fetch(`${url}/`, { method: "POST" })).status, 404);
    } finally { await new Promise(resolve => server.close(resolve)); }
});

group("owner preview, pinned revisions, concurrent edits and exact rollback", root => {
    const privateStore = path.join(root, "state");
    const sources = ["original", "update"].map(name => path.join(root, name));
    const original = fixture(sources[0]);
    const update = fixture(sources[1], "1.1.0");
    assert.throws(() => Store.admit(sources[0], update.digest, "review-wrong", privateStore), /reviewed bundle/);
    Store.admit(sources[0], original.digest, "review-1", privateStore);
    const personalized = { light: {}, dark: { "accent.decoration": "#956bdd", "density.decorative": 3 } };
    const desktop = start(privateStore, null, original.digest, personalized);
    assert.throws(() => app.change(privateStore, alternate, null, { revision: desktop.revision, ticket: desktop.ticket, action: "commit" }), /changed/);
    assert.throws(() => commit(privateStore, "elsewhere", desktop), /changed/);
    assert.throws(() => app.file(privateStore, alternate, null, original.digest, desktop.preview.id, "theme.css"), /unavailable/);
    assert.ok(app.file(privateStore, owner, null, original.digest, desktop.preview.id, "theme.css").bytes.includes("#956bdd"));
    const project = start(privateStore, "alpha", original.digest);
    assert.equal(commit(privateStore, null, desktop).current.id, desktop.preview.id);
    assert.throws(() => commit(privateStore, "alpha", project), /changed/);
    Store.admit(sources[1], update.digest, "review-2", privateStore);
    assert.deepEqual(app.snapshot(privateStore, null).current.overrides, personalized);
    assert.equal(app.snapshot(privateStore, null).current.bundle, original.digest);
    const a = commit(privateStore, "alpha", start(privateStore, "alpha", update.digest));
    const b = commit(privateStore, "beta", start(privateStore, "beta", update.digest));
    assert.equal(a.current.id, b.current.id);
    assert.notEqual(a.current.mountId, b.current.mountId);
    assert.equal(commit(privateStore, null, start(privateStore, null, update.digest)).current.bundle, update.digest);
    Store.disposition(original.digest, "delisted", privateStore);
    assert.throws(() => start(privateStore, "alpha", original.digest), /unavailable/);
    assert.deepEqual(commit(privateStore, null, roll(privateStore, null)).current.overrides, personalized);
    Store.disposition(original.digest, "withdrawn", privateStore);
    assert.equal(app.snapshot(privateStore, null).current, null);
    assert.ok(app.snapshot(privateStore, null).reason);
    assert.throws(() => app.file(privateStore, owner, null, original.digest, desktop.preview.id, "theme.css"), /unavailable/);
    const state = Store.read(privateStore);
    const reset = app.change(privateStore, owner, null, { action: "reset", ticket: null, revision: state.revision });
    assert.equal(reset.current, null);
    assert.equal(app.snapshot(privateStore, "alpha").current, null);
    assert.equal(app.snapshot(privateStore, "beta").current, null);
    assert.ok(app.snapshot(privateStore, "alpha").canRollback);
    assert.equal(Store.read(privateStore).audit.at(-1).action, "reset");
    const reload = JSON.parse(execFileSync(process.execPath, ["-e", "const s=require('./agent/os/theme/Store');process.stdout.write(JSON.stringify(s.read(process.argv[1])))", privateStore], { cwd: path.resolve(__dirname, "../.."), encoding: "utf8" }));
    assert.equal(reload.revision, reset.revision);
    assert.equal(reload.selections.find(row => row.project === "alpha").previous.bundle, update.digest);
});

group("modified files and interrupted admission never become active", root => {
    const privateStore = path.join(root, "state");
    const built = Maker.check(glass);
    Store.admit(glass, built.bundleDigest, "review-glass", privateStore);
    const active = commit(privateStore, null, start(privateStore, null, built.bundleDigest));
    const original = path.join(privateStore, "revisions", built.bundleDigest, "assets/sky-dark.png");
    fs.renameSync(original, original + ".tmp");
    assert.equal(app.snapshot(privateStore, null).current, null);
    assert.throws(() => app.file(privateStore, owner, null, built.bundleDigest, active.current.id, "sky-dark.png"), /Unsupported|unavailable/);
    fs.renameSync(original + ".tmp", original);
    assert.equal(app.snapshot(privateStore, null).current.id, active.current.id);
    const other = fixture(path.join(root, "orphan"));
    const orphan = path.join(privateStore, "revisions", other.digest);
    fs.mkdirSync(orphan, { mode: 0o700 });
    assert.throws(() => start(privateStore, null, other.digest), /unavailable/);
    assert.equal(app.snapshot(privateStore, null).current.id, active.current.id);
});

(async () => {
    let passed = 0;
    for (const { name, run } of test) {
        const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "theme-tests-")));
        try { await run(root); passed++; console.log(`PASS ${name}`); }
        catch (error) { console.error(`FAIL ${name}`, error); }
        finally { fs.rmSync(root, { recursive: true, force: true }); }
    }
    console.log(`${passed}/${test.length} passed`);
    process.exitCode = passed === test.length ? 0 : 1;
})();
