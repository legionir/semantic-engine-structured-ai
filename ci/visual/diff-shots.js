"use strict";

/*--------------------------------------------------------------------------
| Manual visual baseline comparison (UI-0.3)
|--------------------------------------------------------------------------
| Compares fresh screenshots against the committed baseline, pixel by pixel,
| with no image library: PNGs are decoded with the built-in zlib (8-bit,
| non-interlaced grey/RGB/RGBA) and unfiltered in pure JS.
|
|   node ci/visual/diff-shots.js <fresh-dir> <baseline-dir> <out-dir>
|
| Env: VISUAL_DIFF_PCT (default 0.1): the largest changed-pixel fraction, in
| percent, a shot may have before the comparison reports a difference.
|
| Output: visual-diff.json + visual-report.html in <out-dir> (both PNG sets
| are copied next to the report so the artifact is self-contained).
| Exit code: 0 when every shot is within the threshold, 1 otherwise, 2 on
| usage errors. Decoding problems are reported as failures, never thrown.
|--------------------------------------------------------------------------*/

const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const { expectedShots } = require("./shot-manifest");


function usageError(message) {

    process.stderr.write(`diff-shots: ${message}\nusage: node ci/visual/diff-shots.js <fresh-dir> <baseline-dir> <out-dir>\n`);
    process.exitCode = 2;
    return null;
}


/* PNG decoding (RFC 2083, only what Chrome screenshots need). */

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function readU32(buffer, offset) {

    return buffer.readUInt32BE(offset);
}


function parseChunks(buffer) {

    if (buffer.length < 8 || !buffer.subarray(0, 8).equals(PNG_SIGNATURE)) {
        return { ok: false, error: "not a PNG file" };
    }

    let offset = 8;
    let header = null;
    const idat = [];

    while (offset + 8 <= buffer.length) {
        const length = readU32(buffer, offset);
        const type = buffer.subarray(offset + 4, offset + 8).toString("ascii");
        const dataStart = offset + 8;
        const dataEnd = dataStart + length;

        if (dataEnd + 4 > buffer.length) {
            return { ok: false, error: `truncated ${type} chunk` };
        }

        const data = buffer.subarray(dataStart, dataEnd);

        if (type === "IHDR") {
            header = {
                width: readU32(data, 0),
                height: readU32(data, 4),
                bitDepth: data[8],
                colorType: data[9],
                compression: data[10],
                filter: data[11],
                interlace: data[12]
            };
        } else if (type === "IDAT") {
            idat.push(data);
        } else if (type === "IEND") {
            break;
        }

        offset = dataEnd + 4;
    }

    if (!header) {
        return { ok: false, error: "missing IHDR" };
    }

    return { ok: true, header, idat: Buffer.concat(idat) };
}


function paeth(a, b, c) {

    const p = a + b - c;
    const pa = Math.abs(p - a);
    const pb = Math.abs(p - b);
    const pc = Math.abs(p - c);

    if (pa <= pb && pa <= pc) return a;
    if (pb <= pc) return b;
    return c;
}


function unfilterRow(filter, row, previous, bytesPerPixel) {

    const out = Buffer.alloc(row.length);

    for (let i = 0; i < row.length; i++) {
        const a = i >= bytesPerPixel ? out[i - bytesPerPixel] : 0;
        const b = previous ? previous[i] : 0;
        const c = i >= bytesPerPixel && previous ? previous[i - bytesPerPixel] : 0;

        if (filter === 0) out[i] = row[i];
        else if (filter === 1) out[i] = (row[i] + a) & 255;
        else if (filter === 2) out[i] = (row[i] + b) & 255;
        else if (filter === 3) out[i] = (row[i] + ((a + b) >> 1)) & 255;
        else if (filter === 4) out[i] = (row[i] + paeth(a, b, c)) & 255;
        else return null;
    }

    return out;
}


/* Decodes to RGBA. Returns { ok, width, height, data } or { ok: false, error }. */
function decodePng(buffer) {

    const chunks = parseChunks(buffer);

    if (!chunks.ok) {
        return { ok: false, error: chunks.error };
    }

    const { width, height, bitDepth, colorType, compression, filter, interlace } = chunks.header;

    if (bitDepth !== 8) {
        return { ok: false, error: `unsupported bit depth ${bitDepth}` };
    }

    if (colorType !== 0 && colorType !== 2 && colorType !== 6) {
        return { ok: false, error: `unsupported color type ${colorType}` };
    }

    if (compression !== 0 || filter !== 0) {
        return { ok: false, error: "unsupported compression/filter method" };
    }

    if (interlace !== 0) {
        return { ok: false, error: "interlaced PNGs are not supported" };
    }

    if (!Number.isFinite(width) || !Number.isFinite(height) || width === 0 || height === 0) {
        return { ok: false, error: "empty image" };
    }

    const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : 1;
    const stride = width * channels;
    let inflated;

    try {
        inflated = zlib.inflateSync(chunks.idat);
    } catch (error) {
        return { ok: false, error: `bad IDAT stream: ${error.message}` };
    }

    if (inflated.length !== height * (stride + 1)) {
        return { ok: false, error: `bad IDAT size ${inflated.length}, expected ${height * (stride + 1)}` };
    }

    const rgba = Buffer.alloc(width * height * 4);
    let previous = null;
    let offset = 0;

    for (let y = 0; y < height; y++) {
        const type = inflated[offset];
        const row = inflated.subarray(offset + 1, offset + 1 + stride);
        offset += stride + 1;

        const plain = unfilterRow(type, row, previous, channels);

        if (!plain) {
            return { ok: false, error: `unknown filter ${type} on row ${y}` };
        }

        previous = plain;

        for (let x = 0; x < width; x++) {
            const dst = (y * width + x) * 4;
            if (channels === 1) {
                rgba[dst] = plain[x];
                rgba[dst + 1] = plain[x];
                rgba[dst + 2] = plain[x];
                rgba[dst + 3] = 255;
            } else if (channels === 3) {
                rgba[dst] = plain[x * 3];
                rgba[dst + 1] = plain[x * 3 + 1];
                rgba[dst + 2] = plain[x * 3 + 2];
                rgba[dst + 3] = 255;
            } else {
                rgba[dst] = plain[x * 4];
                rgba[dst + 1] = plain[x * 4 + 1];
                rgba[dst + 2] = plain[x * 4 + 2];
                rgba[dst + 3] = plain[x * 4 + 3];
            }
        }
    }

    return { ok: true, width, height, data: rgba };
}


function diffPixels(fresh, baseline) {

    if (fresh.width !== baseline.width || fresh.height !== baseline.height) {
        return { ok: false, error: `size mismatch ${fresh.width}x${fresh.height} vs ${baseline.width}x${baseline.height}` };
    }

    const total = fresh.width * fresh.height;
    let changed = 0;

    for (let i = 0; i < fresh.data.length; i += 4) {
        if (fresh.data[i] !== baseline.data[i] ||
            fresh.data[i + 1] !== baseline.data[i + 1] ||
            fresh.data[i + 2] !== baseline.data[i + 2] ||
            fresh.data[i + 3] !== baseline.data[i + 3]) {
            changed++;
        }
    }

    return { ok: true, changed, total, pct: total === 0 ? 0 : (changed / total) * 100 };
}


function escapeHtml(text) {

    return String(text).replace(/[&<>"']/g, char => ({
        "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    }[char]));
}


function renderReport({ thresholdPct, shots, failed }) {

    const rows = shots.map(shot => {
        const cls = shot.status === "pass" ? "pass" : "fail";
        const detail = shot.status === "pass"
            ? `${shot.pct.toFixed(3)}% changed`
            : escapeHtml(shot.error || `${shot.pct.toFixed(3)}% changed`);
        const images = shot.status === "unreadable" || shot.status.startsWith("missing-") || shot.status === "unexpected"
            ? ""
            : `<a href="fresh/${escapeHtml(shot.file)}"><img src="fresh/${escapeHtml(shot.file)}" loading="lazy" alt="fresh"></a>` +
              `<a href="baseline/${escapeHtml(shot.file)}"><img src="baseline/${escapeHtml(shot.file)}" loading="lazy" alt="baseline"></a>`;

        return `<tr class="${cls}"><td>${escapeHtml(shot.file)}</td><td>${shot.status}</td><td>${detail}</td><td class="shots">${images}</td></tr>`;
    }).join("\n");

    return `<!DOCTYPE html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<title>Visual baseline report</title>\n<style>\nbody { font-family: system-ui, sans-serif; margin: 1em; }\ntable { border-collapse: collapse; width: 100%; }\ntd, th { border: 1px solid #999; padding: 4px 8px; vertical-align: top; }\ntr.pass td { background: #e6f4ea; }\ntr.fail td { background: #fce8e6; }\ntd.shots img { max-width: 220px; margin-right: 8px; border: 1px solid #666; }\n</style>\n</head>\n<body>\n<h1>Visual baseline report (threshold ${thresholdPct}%)</h1>\n<p>${shots.length - failed} passed, ${failed} failed.</p>\n<table>\n<tr><th>Shot</th><th>Status</th><th>Detail</th><th>Fresh vs baseline</th></tr>\n${rows}\n</table>\n</body>\n</html>\n`;
}


function listPngFiles(directory) {

    return fs.readdirSync(directory)
        .filter(name => name.toLowerCase().endsWith(".png"))
        .sort();
}


/* Every manifest entry needs a readable PNG on both sides. Extra names
   also fail so a renamed or stale capture cannot pass silently. */
function diffDirs({ freshDir, baselineDir, outDir, thresholdPct, expected = expectedShots }) {

    if (!Array.isArray(expected) || expected.length === 0 || new Set(expected).size !== expected.length ||
        !expected.every(name => typeof name === "string" && /^[a-z0-9][a-z0-9._-]*\.png$/i.test(name))) {
        throw new Error("visual manifest must contain unique PNG basenames");
    }
    const required = new Set(expected);
    const freshFiles = new Set(listPngFiles(freshDir));
    const baselineFiles = new Set(listPngFiles(baselineDir));
    const shots = [];

    fs.mkdirSync(path.join(outDir, "fresh"), { recursive: true });
    fs.mkdirSync(path.join(outDir, "baseline"), { recursive: true });

    const failure = (file, status, error) => ({ file, status, changed: 0, total: 0, pct: 100, error });
    for (const file of new Set([...freshFiles, ...baselineFiles])) {
        if (!required.has(file)) shots.push(failure(file, "unexpected", "not declared in the expected screenshot manifest"));
    }
    for (const file of expected) {
        const hasFresh = freshFiles.has(file);
        const hasBaseline = baselineFiles.has(file);
        if (hasFresh) fs.copyFileSync(path.join(freshDir, file), path.join(outDir, "fresh", file));
        if (hasBaseline) fs.copyFileSync(path.join(baselineDir, file), path.join(outDir, "baseline", file));
        if (!hasFresh || !hasBaseline) {
            const missing = !hasFresh && !hasBaseline ? "both" : !hasFresh ? "fresh" : "baseline";
            shots.push(failure(file, `missing-${missing}`, `expected screenshot missing from ${missing === "both" ? "both directories" : `${missing} directory`}`));
            continue;
        }

        const fresh = decodePng(fs.readFileSync(path.join(freshDir, file)));
        const baseline = decodePng(fs.readFileSync(path.join(baselineDir, file)));

        if (!fresh.ok) {
            shots.push({ file, status: "unreadable", changed: 0, total: 0, pct: 100, error: `fresh PNG: ${fresh.error}` });
            continue;
        }

        if (!baseline.ok) {
            shots.push({ file, status: "unreadable", changed: 0, total: 0, pct: 100, error: `baseline PNG: ${baseline.error}` });
            continue;
        }

        const diff = diffPixels(fresh, baseline);

        if (!diff.ok) {
            shots.push({ file, status: "dimension-mismatch", changed: 0, total: 0, pct: 100, error: diff.error });
            continue;
        }

        const pass = diff.pct <= thresholdPct;
        shots.push({
            file,
            status: pass ? "pass" : "fail",
            changed: diff.changed,
            total: diff.total,
            pct: diff.pct,
            error: pass ? undefined : `changed pixels ${diff.pct.toFixed(3)}% exceed the ${thresholdPct}% threshold`
        });
    }

    const failed = shots.filter(shot => shot.status !== "pass").length;
    const result = { threshold_pct: thresholdPct, failed, total: shots.length, shots };

    fs.writeFileSync(path.join(outDir, "visual-diff.json"), `${JSON.stringify(result, null, 1)}\n`);
    fs.writeFileSync(path.join(outDir, "visual-report.html"), `${renderReport({ thresholdPct, shots, failed })}\n`);

    return result;
}


function parseThreshold(raw) {

    const value = Number(raw === undefined ? "0.1" : raw);

    if (!Number.isFinite(value) || value < 0 || value > 100) {
        return null;
    }

    return value;
}


function main(argv = process.argv.slice(2), env = process.env) {

    if (argv.length !== 3) {
        usageError("expected exactly three directories");
        return;
    }

    const thresholdPct = parseThreshold(env.VISUAL_DIFF_PCT);

    if (thresholdPct === null) {
        usageError(`bad VISUAL_DIFF_PCT ${JSON.stringify(env.VISUAL_DIFF_PCT)}`);
        return;
    }

    const [freshDir, baselineDir, outDir] = argv;

    for (const [label, directory] of [["fresh", freshDir], ["baseline", baselineDir]]) {
        if (!fs.existsSync(directory) || !fs.statSync(directory).isDirectory()) {
            usageError(`missing ${label} directory ${directory}`);
            return;
        }
    }

    const result = diffDirs({ freshDir, baselineDir, outDir, thresholdPct });

    for (const shot of result.shots) {
        if (shot.status === "pass") {
            process.stdout.write(`ok   ${shot.file} ${shot.pct.toFixed(3)}%\n`);
        } else {
            process.stdout.write(`FAIL ${shot.file} ${shot.status} ${shot.error || ""}\n`.trimEnd() + "\n");
        }
    }

    process.stdout.write(`${result.total - result.failed}/${result.total} shots within ${thresholdPct}%\n`);

    if (result.failed > 0) {
        process.exitCode = 1;
    }
}


if (require.main === module) {
    main();
}

module.exports = { decodePng, diffPixels, diffDirs, parseThreshold };
