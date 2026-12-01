#!/usr/bin/env node
"use strict";

/*
|--------------------------------------------------------------------------
| The 500-line rule, with a shrinking baseline (plan T6)
|--------------------------------------------------------------------------
|
| CLAUDE.md caps a source file at 500 lines. The files that were already
| longer are listed in ci/file-size-baseline.json with their length. This
| check fails when
|   - a file not in the baseline goes over 500 lines, or
|   - a baseline file grows past its recorded length.
| A baseline file that got shorter (or under 500) is reported, and
| `--update` rewrites the baseline to the current, smaller numbers, so the
| list only ever shrinks.
|
|   node ci/check-file-size.js [--update]
|--------------------------------------------------------------------------
*/

const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const BASELINE = path.join(__dirname, "file-size-baseline.json");
const SCANNED = ["agent", "web", "bin", "ci"];
const SKIPPED = new Set(["node_modules", "vendor"]);

function limit() { return 500; }


function lineCount(file) {

    const text = fs.readFileSync(file, "utf8");
    return text.length === 0 ? 0 : text.split("\n").length - (text.endsWith("\n") ? 1 : 0);
}


function sources() {

    const found = {};

    const walk = directory => {
        for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
            const full = path.join(directory, entry.name);
            if (entry.isDirectory()) {
                if (!SKIPPED.has(entry.name)) walk(full);
            } else if (/\.(js|mjs|cjs)$/.test(entry.name)) {
                found[path.relative(ROOT, full).split(path.sep).join("/")] = lineCount(full);
            }
        }
    };

    for (const root of SCANNED) {
        const full = path.join(ROOT, root);
        if (fs.existsSync(full)) walk(full);
    }

    return found;
}


function baseline() {

    return fs.existsSync(BASELINE) ? JSON.parse(fs.readFileSync(BASELINE, "utf8")) : {};
}


function check(current = sources(), recorded = baseline()) {

    const problems = [];
    const shrunk = [];

    for (const [file, lines] of Object.entries(current)) {
        if (lines <= limit()) continue;
        if (!(file in recorded)) problems.push(`${file}: ${lines} lines (limit ${limit()}); split it`);
        else if (lines > recorded[file]) problems.push(`${file}: grew from ${recorded[file]} to ${lines} lines; it may only shrink`);
    }

    for (const [file, lines] of Object.entries(recorded)) {
        const now = current[file];
        if (now === undefined || now < lines) shrunk.push(`${file}: ${lines} -> ${now === undefined ? "removed" : now}`);
    }

    return { problems, shrunk };
}


/* the baseline rewritten to today's numbers: only files still over the limit */
function updated(current = sources(), recorded = baseline()) {

    const next = {};

    for (const file of Object.keys(recorded).sort()) {
        const now = current[file];
        if (now !== undefined && now > limit()) next[file] = Math.min(now, recorded[file]);
    }

    return next;
}


if (require.main === module) {

    if (process.argv.includes("--update")) {
        fs.writeFileSync(BASELINE, `${JSON.stringify(updated(), null, 2)}\n`);
    }

    const { problems, shrunk } = check();

    for (const line of problems) console.error(line);
    for (const line of shrunk) console.log(`shrunk: ${line} (run with --update to lower the baseline)`);

    const size = Object.keys(baseline()).length;
    console.log(`files over ${limit()} lines in the baseline: ${size}; problems: ${problems.length}`);
    process.exit(problems.length ? 1 : 0);
}


module.exports = { check, updated, sources, baseline, lineCount, limit };
