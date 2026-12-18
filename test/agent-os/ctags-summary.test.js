"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const reader = import("../../web/public/desktop/ctags-summary.mjs");
const index = (...chunks) => Buffer.from(chunks.map(row => JSON.stringify(row)).join("\r\n") + "\r\n");
const tag = { _type: "tag", name: "LoadRésumé", path: "./src/record.js", line: 18, kind: "function", scope: "Catalog",
    pattern: "Synthetic pattern text is not used", documentation: "Other synthetic marker" };
const version = { _type: "ptag", name: "JSON_OUTPUT_VERSION", path: "1.0" };
const invalid = { code: "CTAGS_INVALID" };

test("a saved Ctags JSON Lines file projects only inert symbol fields", async () => {
    const { summarizeCtags } = await reader;
    const extra = { _type: "ptag", name: "TAG_FILE_SORTED", path: "1", pattern: "must not be shown" };
    const missingLine = { _type: "tag", name: "Model<T>", kind: "class", path: "src/Model.ts", extras: ["fixture"] };
    const parsed = summarizeCtags(index(version, extra, tag, missingLine));
    assert.deepEqual(parsed, { symbols: [
        { name: "LoadRésumé", path: "src/record.js", line: 18, kind: "function", scope: "Catalog" },
        { name: "Model<T>", path: "src/Model.ts", line: null, kind: "class", scope: "" }
    ], ignored: 0 });
    assert.deepEqual(summarizeCtags(index(tag)).symbols, parsed.symbols.slice(0, 1));
    assert.deepEqual(summarizeCtags(index(version)), { symbols: [], ignored: 0 });
});

test("out-of-scope or unsupported location strings are counted, not displayed", async () => {
    const { summarizeCtags } = await reader;
    const unsupported = ["/home/fixture.js", " /home/fixture.js", "../other.js", "src/../../other.js", "C:/synthetic/file.js", "https://fixture.invalid/file", "src\\file.js", "src//placeholder.js", "src/\u202efile.js"];
    const parsed = summarizeCtags(index(...unsupported.map(path => ({ ...tag, path })), { ...tag, line: 0 },
        { ...tag, line: "18" }, { ...tag, line: null }, { ...tag, name: "tag\nline" }, tag));
    assert.equal(parsed.ignored, unsupported.length + 4);
    assert.equal(parsed.symbols.length, 1);
    assert.equal(parsed.symbols[0].name, tag.name);
    for (const marker of unsupported) assert.ok(!JSON.stringify(parsed).includes(marker));
});

test("unknown, damaged and oversized indexes fail closed", async () => {
    const { summarizeCtags } = await reader;
    const small = { _type: "tag", name: "a", path: "a.js" };
    for (const sample of [Buffer.alloc(256 * 1024 + 1), Buffer.from([0xff]), Buffer.from("{\n"),
        index({ ...version, path: "2.0" }), index(version, version), index(null), index([]), index({ ...tag, _type: "unknown" }),
        Buffer.from("\n".repeat(4098)), index({ ...tag, pattern: "x".repeat(8192) }), index(...Array(2001).fill(small))]) {
        assert.throws(() => summarizeCtags(sample), invalid);
    }
    assert.equal(summarizeCtags(index(...Array(2000).fill(small))).symbols.length, 2000);
});
