"use strict";

/*
| Q7-3 (U1/U10): timestamps render in the viewer's local timezone, never
| hardcoded UTC. Locale stays English; this test uses Asia/Tehran only as
| a timezone sample (UTC+3:30) with en-GB formatting — no Persian strings.
*/

const assert = require("assert");
const path = require("path");
const { execFileSync } = require("child_process");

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

async function loadClock() {
    const mod = await import(
        require("url").pathToFileURL(
            path.join(__dirname, "..", "..", "web", "public", "app", "formatters.js")
        ).href
    );
    return mod.clock;
}

function clockInTZ(tz, at) {
    const script =
        "import(" + JSON.stringify(
            require("url").pathToFileURL(
                path.join(__dirname, "..", "..", "web", "public", "app", "formatters.js")
            ).href
        ) + ").then(m => console.log(m.clock(" + JSON.stringify(at) + ")));";
    const out = execFileSync(
        process.execPath,
        ["--input-type=module", "-e", script],
        { env: Object.assign({}, process.env, { TZ: tz }), encoding: "utf8", timeout: 20000 }
    );
    return out.trim();
}

async function main() {
    const clock = await loadClock();
    const at = "2026-01-01T00:00:00.000Z";

    await test("clock() equals local en-GB wall time (not hardcoded UTC)", () => {
        const expectedLocal = new Date(at).toLocaleTimeString("en-GB", { hour12: false });
        assert.strictEqual(clock(at), expectedLocal);
    });

    await test("clock() follows TZ: UTC vs Asia/Tehran differ by +3:30", () => {
        const utc = clockInTZ("UTC", at);
        const tehran = clockInTZ("Asia/Tehran", at);
        assert.strictEqual(utc, "00:00:00");
        assert.strictEqual(tehran, "03:30:00");
        assert.notStrictEqual(utc, tehran);
    });

    await test("clock() matches Intl in the child timezone", () => {
        const tehran = clockInTZ("Asia/Tehran", at);
        const expected = new Intl.DateTimeFormat("en-GB", {
            hour: "2-digit", minute: "2-digit", second: "2-digit",
            hour12: false, timeZone: "Asia/Tehran"
        }).format(new Date(at));
        assert.strictEqual(tehran, expected);
    });

    const failed = results.filter(r => !r.ok);
    console.log("\n" + (results.length - failed.length) + "/" + results.length + " passed");
    process.exit(failed.length === 0 ? 0 : 1);
}

main();
