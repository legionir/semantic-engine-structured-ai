"use strict";

const fs = require("node:fs");
const { inspectFile } = require("./Archive");
const { version } = require("./Compiler");
const { json, readFile } = require("./Package");
const { digestPattern, invalid } = require("./Schema");
const { isDeepStrictEqual } = require("node:util");

const reviewId = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$(?![\s\S])/;
const digest = new RegExp(digestPattern);
const hex = value => typeof value === "string" && value.length === 64 && digest.test(value);
const validReviewId = value => typeof value === "string" && reviewId.test(value);

function assertFileDigest(loaded, expected) {
    if (!hex(expected) || loaded.fileDigest !== expected) throw invalid("The theme file differs from the exact reviewed file digest.");
}

function record(loaded, id) {
    if (!validReviewId(id)) throw invalid("Supply a local review ID (1–80 letters, digits, dots, underscores or hyphens, starting with a letter or digit).");
    const { name, author, license, id: themeId, version: themeVersion } = loaded.theme.manifest;
    return { kind: "desktop-theme-import-review", schemaVersion: 1, reviewId: id, fileDigest: loaded.fileDigest,
        bundleDigest: loaded.artifact.digest, compilerVersion: version, themeContract: 1, themeId, themeVersion, name, author, license };
}

// The local operator records that preview and rights were reviewed. The
// maker does not supply this record, and it is not identity or license proof.
function reviewFile(file, expected, id, output) {
    const loaded = inspectFile(file);
    assertFileDigest(loaded, expected);
    const review = record(loaded, id);
    fs.writeFileSync(output, `${JSON.stringify(review, null, 2)}\n`, { flag: "wx", mode: 0o600, flush: true });
    return review;
}

function reviewedFile(file, expected, receipt) {
    const loaded = inspectFile(file);
    assertFileDigest(loaded, expected);
    const submitted = json(readFile(receipt, 4096), "theme import review");
    const review = record(loaded, submitted?.reviewId);
    if (!isDeepStrictEqual(submitted, review)) throw invalid("The review record does not match this theme file and validation contract.");
    return { ...loaded, review };
}

module.exports = { reviewFile, reviewedFile, validReviewId, hex };
