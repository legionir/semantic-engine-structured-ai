"use strict";

/*
| G6-6: the Appearance prefs (text size, motion, haptics) live in
| localStorage and apply pre-paint off <html>, like the theme choice.
| appearance.js is a classic head script (no imports), so it is loaded
| here through vm with fakes and driven through its public surface.
*/

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const APPEARANCE_JS = path.join(__dirname, "..", "..", "web", "public", "appearance.js");

const results = [];


async function test(name, fn) {
    try {
        await fn();
        results.push({ name, ok: true });
        console.log(`  ok   ${name}`);
    } catch (error) {
        results.push({ name, ok: false, error });
        console.log(`  FAIL ${name}: ${error && error.message}`);
    }
}


function fakeElement() {
    const attrs = new Map();
    return {
        style: {},
        getAttribute: name => (attrs.has(name) ? attrs.get(name) : null),
        setAttribute: (name, value) => { attrs.set(name, String(value)); },
        removeAttribute: name => { attrs.delete(name); },
        has: name => attrs.has(name),
    };
}

const plain = value => JSON.parse(JSON.stringify(value));

function boot(seed) {
    let stored = seed === undefined ? null : seed;
    const storage = {
        getItem: () => stored,
        setItem: (_key, value) => { stored = String(value); },
        removeItem: () => { stored = null; },
        saved: () => stored,
    };
    const element = fakeElement();
    const sandbox = {
        window: { localStorage: storage },
        document: { documentElement: element },
    };
    sandbox.window.window = sandbox.window;
    vm.runInNewContext(fs.readFileSync(APPEARANCE_JS, "utf8"), sandbox, { filename: "appearance.js" });
    return { api: sandbox.window.StructuredAiAppearance, element, storage };
}


async function main() {
    await test("defaults apply cleanly with empty storage", () => {
        const { api, element } = boot(null);
        assert.deepStrictEqual(plain(api.get()), { textScale: 100, motion: "system", haptics: true });
        assert.strictEqual(element.style.fontSize, "");
        assert.strictEqual(element.has("data-appearance-motion"), false);
        assert.strictEqual(element.has("data-haptics"), false);
    });

    await test("a text size writes localStorage and scales <html>", () => {
        const { api, element, storage } = boot(null);
        api.set({ textScale: 112 });
        assert.strictEqual(api.get().textScale, 112);
        assert.strictEqual(element.style.fontSize, "112%");
        assert.ok(JSON.parse(storage.saved()).textScale === 112);
        api.set({ textScale: 100 });
        assert.strictEqual(element.style.fontSize, "");
    });

    await test("unknown scales and motions fall back to the defaults", () => {
        const { api } = boot(JSON.stringify({ textScale: 999, motion: "party", haptics: "maybe" }));
        assert.deepStrictEqual(plain(api.get()), { textScale: 100, motion: "system", haptics: true });
    });

    await test("corrupt storage reads as the defaults and never throws", () => {
        const { api, element } = boot("{nope");
        assert.deepStrictEqual(plain(api.get()), { textScale: 100, motion: "system", haptics: true });
        assert.strictEqual(element.style.fontSize, "");
    });

    await test("reduced motion and haptics-off land on data attributes", () => {
        const { api, element } = boot(null);
        api.set({ motion: "reduced" });
        assert.strictEqual(element.getAttribute("data-appearance-motion"), "reduced");
        api.set({ motion: "system" });
        assert.strictEqual(element.has("data-appearance-motion"), false);
        api.set({ haptics: false });
        assert.strictEqual(element.getAttribute("data-haptics"), "off");
        api.set({ haptics: true });
        assert.strictEqual(element.has("data-haptics"), false);
    });

    await test("reset clears the stored choice and restores the defaults", () => {
        const { api, element, storage } = boot(null);
        api.set({ textScale: 125, motion: "full", haptics: false });
        api.reset();
        assert.deepStrictEqual(plain(api.get()), { textScale: 100, motion: "system", haptics: true });
        assert.strictEqual(storage.saved(), null);
        assert.strictEqual(element.style.fontSize, "");
        assert.strictEqual(element.has("data-appearance-motion"), false);
        assert.strictEqual(element.has("data-haptics"), false);
    });

    const failed = results.filter(item => !item.ok);
    console.log(`\n${results.length - failed.length}/${results.length} passed`);
    process.exit(failed.length === 0 ? 0 : 1);
}


main();