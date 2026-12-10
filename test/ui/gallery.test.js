"use strict";

/*
| F0-3 gallery regression guard (no browser needed).
| 1. Every stylesheet / script / module the gallery references resolves to a
|    file on disk, so the page cannot rot when ui/* moves.
| 2. Live parity: every ui/icon.js glyph ships the vendor path (mirrors the
|    page's own parity line), vendor set keeps the 40-icon contract.
| 3. Owner rule: no Persian text and no RTL in the dev gallery (en only).
*/

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { pathToFileURL } = require("url");
const harness = require("./harness");

const browser = harness.createWindow();
harness.installGlobals(browser);

const PUBLIC_DIR = path.join(__dirname, "..", "..", "web", "public");
const DEV_DIR = path.join(PUBLIC_DIR, "dev");

const results = [];

async function test(name, fn) {
    try {
        await fn();
        results.push({ name, ok: true });
        console.log("  ok   " + name);
    } catch (error) {
        results.push({ name, ok: false, error });
        console.log("  FAIL " + name);
        console.log("       " + error.message);
    }
}

function galleryHtml() {
    return fs.readFileSync(path.join(DEV_DIR, "gallery.html"), "utf8");
}

async function main() {
    await test("linked stylesheets and scripts resolve on disk", () => {
        const html = galleryHtml();
        const refs = [
            ...[...html.matchAll(/<link[^>]*href="([^"]+)"/g)].map((m) => m[1]),
            ...[...html.matchAll(/<script[^>]*src="([^"]+)"/g)].map((m) => m[1]),
        ];
        assert.ok(refs.length >= 10, "gallery links its assets, found " + refs.length);
        for (const ref of refs) {
            const file = path.resolve(PUBLIC_DIR, "." + ref);
            assert.ok(file.startsWith(PUBLIC_DIR + path.sep), "stays inside web/public: " + ref);
            assert.ok(fs.existsSync(file), "missing asset: " + ref);
        }
    });

    await test("inline module imports resolve on disk", () => {
        const html = galleryHtml();
        const block = html.match(/<script type="module">([\s\S]*?)<\/script>/)[1];
        const imports = [...block.matchAll(/from\s+["']([^"']+)["']/g)].map((m) => m[1]);
        assert.ok(imports.length >= 8, "gallery imports its modules, found " + imports.length);
        for (const ref of imports) {
            const file = path.resolve(DEV_DIR, ref);
            assert.ok(file.startsWith(PUBLIC_DIR + path.sep), "stays inside web/public: " + ref);
            assert.ok(fs.existsSync(file), "missing module: " + ref);
        }
    });

    await test("ui/icon.js glyphs are all in vendor/icons.js (40-icon contract)", async () => {
        const iconMod = await import(pathToFileURL(path.join(PUBLIC_DIR, "ui", "icon.js")).href);
        const vendorMod = await import(pathToFileURL(path.join(PUBLIC_DIR, "vendor", "icons.js")).href);
        const names = iconMod.ICON_NAMES;
        const vendor = vendorMod.ICONS;
        assert.ok(Object.keys(vendor).length >= 40, "vendor set keeps 40 glyphs, has " + Object.keys(vendor).length);
        assert.deepStrictEqual(names.filter((n) => !vendor[n]), [], "ui glyphs missing a vendor path");
    });

    await test("dev gallery stays English-only: no Persian text, no RTL", () => {
        for (const file of ["gallery.html", "gallery.css"]) {
            const text = fs.readFileSync(path.join(DEV_DIR, file), "utf8");
            assert.ok(!/[\u0600-\u06FF]/.test(text), file + " contains Persian characters");
            assert.ok(!/\brtl\b/i.test(text), file + " mentions rtl");
            assert.ok(!/Vazirmatn/i.test(text), file + " references Vazirmatn");
        }
    });

    const failed = results.filter((r) => !r.ok);
    console.log("\n" + (results.length - failed.length) + "/" + results.length + " passed");
    process.exit(failed.length === 0 ? 0 : 1);
}

main();
