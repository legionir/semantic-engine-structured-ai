"use strict";

/*
| UI-5.4 (B6): one byte formatter for the whole app, with a fixed rounding
| table so a size cannot read differently between home and the console.
*/

const assert = require("assert");
let formatBytes;

const results = [];


async function test(name, fn) {
    try {
        await fn();
        results.push({ name, ok: true });
        console.log(`  ok   ${name}`);
    } catch (error) {
        results.push({ name, ok: false, error });
        console.log(`  FAIL ${name}`);
        console.log(`       ${error.message}`);
    }
}


async function main() {

    ({ formatBytes } = await import(require("url").pathToFileURL(
        require("path").join(__dirname, "..", "..", "web", "public", "ui", "format.js")
    ).href));

    await test("the rounding table is standard", () => {
        const table = [
            [0, "0 B"],
            [999, "999 B"],
            [1024, "1.0 KB"],
            [1536, "1.5 KB"],
            [1048576, "1.0 MB"],
            [1572864, "1.5 MB"],
            [1073741824, "1.0 GB"]
        ];
        for (const [input, expected] of table) {
            assert.equal(formatBytes(input), expected, `${input} -> ${expected}`);
        }
    });

    await test("missing or non-numeric input renders as empty, never NaN", () => {
        assert.equal(formatBytes(null), "");
        assert.equal(formatBytes(undefined), "");
        assert.equal(formatBytes("not-a-number"), "");
    });

    await test("numeric strings are accepted", () => {
        assert.equal(formatBytes("2048"), "2.0 KB");
    });

    const failed = results.filter(item => !item.ok);
    console.log(`\n${results.length - failed.length}/${results.length} passed`);
    process.exit(failed.length === 0 ? 0 : 1);
}


main();
