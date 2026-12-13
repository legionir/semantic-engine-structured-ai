"use strict";

/*--------------------------------------------------------------------------
| UI-0.3: the visual gate decodes and compares PNGs with the built-in zlib
| only. Fixtures are encoded here, so the test needs no image library.
|--------------------------------------------------------------------------*/

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const zlib = require("zlib");

const shots = require(path.join(__dirname, "..", "..", "ci", "visual", "diff-shots.js"));

const results = [];

function test(name, fn) {

    try {
        fn();
        results.push(true);
        console.log(`  ok   ${name}`);
    } catch (error) {
        results.push(false);
        console.log(`  FAIL ${name}\n       ${error.message}`);
    }
}


/* minimal PNG encoder: 8-bit RGBA, filter 0, one IDAT. */

const CRC_TABLE = (() => {

    const table = new Array(256);

    for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        table[n] = c >>> 0;
    }

    return table;
})();

function crc32(buffer) {

    let crc = 0xffffffff;

    for (const byte of buffer) {
        crc = CRC_TABLE[(crc ^ byte) & 255] ^ (crc >>> 8);
    }

    return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {

    const header = Buffer.alloc(8);
    header.writeUInt32BE(data.length, 0);
    header.write(type, 4, "ascii");

    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type, "ascii"), data])), 0);

    return Buffer.concat([header, data, crc]);
}

function encodePng(width, height, paint) {

    const rows = [];

    for (let y = 0; y < height; y++) {
        const row = Buffer.alloc(width * 4);
        for (let x = 0; x < width; x++) {
            const [r, g, b, a] = paint(x, y);
            row[x * 4] = r;
            row[x * 4 + 1] = g;
            row[x * 4 + 2] = b;
            row[x * 4 + 3] = a;
        }
        rows.push(Buffer.concat([Buffer.from([0]), row]));
    }

    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(width, 0);
    ihdr.writeUInt32BE(height, 4);
    ihdr[8] = 8;
    ihdr[9] = 6;
    ihdr[12] = 0;

    return Buffer.concat([
        Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
        chunk("IHDR", ihdr),
        chunk("IDAT", zlib.deflateSync(Buffer.concat(rows))),
        chunk("IEND", Buffer.alloc(0))
    ]);
}

const solid = (r, g, b, a = 255) => () => [r, g, b, a];

function paintDiff(base, spots) {

    const set = new Set(spots.map(([x, y]) => `${x},${y}`));

    return (x, y) => (set.has(`${x},${y}`) ? [255, 0, 0, 255] : base(x, y));
}

function tempDirs() {

    const root = fs.mkdtempSync(path.join(os.tmpdir(), "visual-diff-test-"));
    const fresh = path.join(root, "fresh");
    const baseline = path.join(root, "baseline");
    const out = path.join(root, "out");

    fs.mkdirSync(fresh, { recursive: true });
    fs.mkdirSync(baseline, { recursive: true });

    return { root, fresh, baseline, out };
}


test("identical shots decode and match at 0%", () => {

    const png = encodePng(10, 10, solid(1, 2, 3));
    const a = shots.decodePng(png);
    const b = shots.decodePng(png);

    assert.equal(a.ok, true);
    assert.equal(a.width, 10);
    assert.equal(a.height, 10);

    const diff = shots.diffPixels(a, b);
    assert.equal(diff.ok, true);
    assert.equal(diff.changed, 0);
    assert.equal(diff.pct, 0);
});

test("a truncated file is an error value, not a throw", () => {

    const bad = shots.decodePng(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0]));

    assert.equal(bad.ok, false);
    assert.match(bad.error, /truncated|missing IHDR|not a PNG/);
});

test("the gate passes tiny drift and fails past 0.1%", () => {

    const { fresh, baseline, out } = tempDirs();
    const base = solid(10, 20, 30);

    fs.writeFileSync(path.join(baseline, "tiny.png"), encodePng(100, 100, base));
    fs.writeFileSync(path.join(fresh, "tiny.png"), encodePng(100, 100, paintDiff(base, [[1, 1], [2, 2], [3, 3], [4, 4], [5, 5]])));

    const bigSpots = [];
    for (let i = 0; i < 200; i++) bigSpots.push([i % 100, Math.floor(i / 100)]);
    fs.writeFileSync(path.join(baseline, "big.png"), encodePng(100, 100, base));
    fs.writeFileSync(path.join(fresh, "big.png"), encodePng(100, 100, paintDiff(base, bigSpots)));

    const result = shots.diffDirs({ freshDir: fresh, baselineDir: baseline, outDir: out, thresholdPct: 0.1, expected: ["tiny.png", "big.png"] });
    const byFile = Object.fromEntries(result.shots.map(shot => [shot.file, shot]));

    assert.equal(byFile["tiny.png"].status, "pass", "5/10000 = 0.05%");
    assert.equal(byFile["big.png"].status, "fail", "200/10000 = 2%");
    assert.equal(result.failed, 1);
    assert.ok(fs.existsSync(path.join(out, "visual-diff.json")));
    assert.ok(fs.existsSync(path.join(out, "visual-report.html")));
});

test("a missing baseline and a size mismatch fail the shot", () => {

    const { fresh, baseline, out } = tempDirs();

    fs.writeFileSync(path.join(fresh, "new.png"), encodePng(4, 4, solid(0, 0, 0)));
    fs.writeFileSync(path.join(baseline, "small.png"), encodePng(4, 4, solid(0, 0, 0)));
    fs.writeFileSync(path.join(fresh, "small.png"), encodePng(8, 4, solid(0, 0, 0)));

    const result = shots.diffDirs({ freshDir: fresh, baselineDir: baseline, outDir: out, thresholdPct: 0.1, expected: ["new.png", "small.png"] });
    const byFile = Object.fromEntries(result.shots.map(shot => [shot.file, shot]));

    assert.equal(byFile["new.png"].status, "missing-baseline");
    assert.equal(byFile["small.png"].status, "dimension-mismatch");
    assert.equal(result.failed, 2);
});

test("manifest rejects missing fresh shots, empty sets, and stale extras", () => {
    const { fresh, baseline, out } = tempDirs();
    const png = encodePng(2, 2, solid(1, 2, 3));
    fs.writeFileSync(path.join(baseline, "fresh-missing.png"), png);
    fs.writeFileSync(path.join(fresh, "not-expected.png"), png);
    const args = { freshDir: fresh, baselineDir: baseline, outDir: out, thresholdPct: 0.1 };
    const result = shots.diffDirs({ ...args, expected: ["fresh-missing.png", "both-missing.png"] });
    assert.deepEqual(result.shots.map(shot => shot.status), ["unexpected", "missing-fresh", "missing-both"]);
    assert.equal(result.failed, 3);
    assert.throws(() => shots.diffDirs({ ...args, expected: [] }), /visual manifest/);
});

test("the committed baseline matches the expected capture plan", () => {
    const { expectedShots } = require("../../ci/visual/shot-manifest");
    const baseline = path.join(__dirname, "../../docs/audit-evidence/screenshots/after");
    assert.ok(expectedShots.length > 0);
    assert.deepEqual(fs.readdirSync(baseline).filter(name => name.endsWith(".png")).sort(), [...expectedShots].sort());
});

test("threshold parsing keeps the 0.1 default and rejects garbage", () => {

    assert.equal(shots.parseThreshold(undefined), 0.1);
    assert.equal(shots.parseThreshold("0.5"), 0.5);
    assert.equal(shots.parseThreshold("abc"), null);
    assert.equal(shots.parseThreshold("-1"), null);
    assert.equal(shots.parseThreshold("101"), null);
});

const passed = results.filter(Boolean).length;
console.log(`\n${passed}/${results.length} passed`);
process.exit(passed === results.length ? 0 : 1);
