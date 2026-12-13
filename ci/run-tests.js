#!/usr/bin/env node
"use strict";

/*
|--------------------------------------------------------------------------
| One test runner for every OS (roadmap P1-5)
|--------------------------------------------------------------------------
|
| `npm test` used to be a long `node a && node b && ...` chain: the first
| failure hid every later file, and the shell chain behaves differently
| under cmd.exe. This runner reads the files from ci/test-groups.js (plan
| T2: one list; --package reads a package.json chain instead), runs each
| in its own Node process with empty stdin and a time limit, and reports
| every file:
|
|   node ci/run-tests.js [--group <name>] [--out out.txt] [--junit junit.xml]
|                        [--timeout-ms 600000] [--only <substring>]
|
| A run over the groups also fails when it changed a tracked file of the
| checkout (plan T1, ci/tracked-files.js).
|
| Exit code 0 only when every file passed. Nothing here needs a POSIX
| shell, `sleep`, `cat` or `timeout`.
|
| Each file gets the canonical spelling of the temp folder (TMPDIR on
| POSIX, TEMP/TMP on Windows): macOS hands out /var/... which is a link
| to /private/var/..., and Windows runners hand out 8.3 short names
| (C:\Users\RUNNER~1\...). The code under test resolves real paths, so
| a test comparing against os.tmpdir() must see the same spelling.
|
| Exit code 0 is not enough on its own: a file must also end with its
| "N/N passed" summary. A test awaiting a promise that never settles lets
| Node run out of work and exit with code 0 in the middle of the file, so
| every later test is skipped without a failure; the missing summary is
| what gives that away.
|
| The --out report lists failures first and keeps, per failing file, the
| FAIL lines with what follows them (or the tail when there are none), so
| a size-limited CI comment still shows why each file failed.
|--------------------------------------------------------------------------
*/

const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const ROOT = path.resolve(__dirname, "..");


function parseArguments(argv) {

    const options = { out: null, junit: null, timeoutMs: 600000, only: null, group: null, packageFile: null };

    for (let index = 0; index < argv.length; index += 1) {

        const arg = argv[index];
        const value = () => argv[++index];

        if (arg === "--out") options.out = value();
        else if (arg === "--junit") options.junit = value();
        else if (arg === "--timeout-ms") options.timeoutMs = Number(value()) || options.timeoutMs;
        else if (arg === "--only") options.only = value();
        else if (arg === "--group") options.group = value();
        else if (arg === "--package") options.packageFile = path.resolve(value());
        else if (arg === "--help" || arg === "-h") options.help = true;
        else throw new Error(`unknown option ${arg}`);
    }

    return options;
}


/*
| "node a.js && node b.js --flag" -> [{ file: "a.js", args: [] }, { file: "b.js", args: ["--flag"] }]
*/
function testFiles(packageJson) {

    const scripts = (packageJson && packageJson.scripts) || {};
    const chain = scripts["test:files"] || scripts.test || "";

    return String(chain)
        .split("&&")
        .map(part => part.trim())
        .filter(Boolean)
        .map(part => part.split(/\s+/))
        .filter(words => words[0] === "node" && words.length > 1)
        .map(words => ({ file: words[1], args: words.slice(2) }));
}


function tail(text, lines) {

    const all = String(text || "").split(/\r?\n/);

    return all.slice(Math.max(0, all.length - lines)).join("\n");
}


/*
| The lines that say why a file failed: each FAIL / "not ok" line with the
| three lines after it, and error headers (Error:, AssertionError, ERR_).
| Without any such line the last `fallback` lines are kept.
*/
function digest(text, limit = 60, fallback = 30) {

    const all = String(text || "").split(/\r?\n/);
    const keep = new Set();

    all.forEach((line, index) => {

        if (/^\s*(FAIL|not ok)\b/.test(line)) {
            for (let next = index; next < Math.min(all.length, index + 4); next += 1) {
                keep.add(next);
            }
        } else if (/(^|\s)(\w*Error\b[:\s\[]|ERR_[A-Z_]+)/.test(line) && !/^\s+at\s/.test(line)) {
            keep.add(index);
        }
    });

    if (!keep.size) {
        return tail(text, fallback);
    }

    const picked = [...keep].sort((a, b) => a - b).slice(0, limit).map(index => all[index]);

    return `${picked.join("\n")}\n  ...\n${tail(text, 3)}`;
}


/* One spelling of the temp folder: links and 8.3 short names resolved. */
function canonicalTemp() {

    const temp = os.tmpdir();

    try {
        return fs.realpathSync.native(temp);
    } catch {
        return temp;
    }
}


/* Only process/toolchain inputs needed by the suite. Do not inherit parent
   settings, proxy variables, tokens, NODE_OPTIONS, or real user homes. */
function childEnvironment(base, platform, scratch) {

    const env = {};
    const allow = new Set(["PATH", "LANG", "LC_ALL", "TZ", "SYSTEMROOT", "WINDIR", "COMSPEC", "PATHEXT",
        "CI", "TEST_TIME_SCALE", "CHROME_PATH", "CHROME_HEADLESS", "REQUIRE_BROWSER", "NODE_V8_COVERAGE"]);
    for (const [key, value] of Object.entries(base)) {
        if (allow.has(platform === "win32" ? key.toUpperCase() : key) && value !== undefined) env[key] = value;
    }

    const home = path.join(scratch, "home");
    const temp = path.join(scratch, "tmp");
    Object.assign(env, {
        CI: base.CI || "true",
        HOME: home,
        TMPDIR: temp,
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: path.join(home, ".gitconfig"),
        GIT_TERMINAL_PROMPT: "0",
        STRUCTURED_AI_DATA_HOME: path.join(scratch, "data"),
        STRUCTURED_AI_ROOT: path.join(scratch, "root"),
        AGENT_ENV_FILE: "none"
    });
    if (platform === "win32") Object.assign(env, { TEMP: temp, TMP: temp, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home });
    return env;
}


function xmlEscape(text) {

    return String(text)
        .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
}


function junit(results, seconds) {

    const failures = results.filter(result => !result.ok).length;

    const cases = results.map(result =>
        `  <testcase classname="structured-ai" name="${xmlEscape(result.file)}" time="${result.seconds.toFixed(3)}">` +
        (result.ok
            ? ""
            : `\n    <failure message="${xmlEscape(result.status)}">${xmlEscape(tail(result.output, 200))}</failure>\n  `) +
        "</testcase>"
    );

    return `<?xml version="1.0" encoding="UTF-8"?>\n` +
        `<testsuite name="structured-ai npm test" tests="${results.length}" failures="${failures}" time="${seconds.toFixed(3)}">\n` +
        `${cases.join("\n")}\n</testsuite>\n`;
}


/*
| A complete legacy summary or Node.js test-runner TAP summary, or null.
| An exit-0 file must report every test as passed (see the header).
*/
function summaryOf(text) {

    const lines = String(text || "").split(/\r?\n/);

    for (let index = lines.length - 1; index >= 0; index -= 1) {

        const match = /\b(\d+)\/(\d+)\b[^\n]*\bpassed\b/i.exec(lines[index]);

        if (match) {
            return { passed: Number(match[1]), total: Number(match[2]), line: lines[index].trim() };
        }
    }

    const metric = name => {
        const expression = new RegExp("^\\s*(?:#|ℹ)\\s*" + name + "\\s+(\\d+)\\s*$", "i");
        for (let index = lines.length - 1; index >= 0; index -= 1) {
            const match = expression.exec(lines[index]);
            if (match) return Number(match[1]);
        }
        return null;
    };

    const total = metric("tests");
    const passed = metric("pass");
    const failed = metric("fail");

    if (total !== null && passed !== null && failed !== null) {
        return {
            passed,
            total,
            line: passed + "/" + total + " passed (TAP; " + failed + " failed)"
        };
    }

    return null;
}


function runOne(entry, options) {

    const started = Date.now();
    const scratch = fs.mkdtempSync(path.join(canonicalTemp(), "structured-ai-test-"));
    let child;
    try {
        const env = childEnvironment(process.env, process.platform, scratch);
        fs.mkdirSync(env.HOME);
        fs.mkdirSync(env.TMPDIR);
        child = spawnSync(process.execPath, [entry.file, ...entry.args], {
            cwd: options.packageFile ? path.dirname(options.packageFile) : ROOT,
            input: "",
            encoding: "utf8",
            timeout: options.timeoutMs,
            killSignal: "SIGKILL",
            maxBuffer: 64 * 1024 * 1024,
            windowsHide: true,
            env
        });
    } finally {
        fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }

    const seconds = (Date.now() - started) / 1000;
    const output = `${child.stdout || ""}${child.stderr ? `\n${child.stderr}` : ""}`;

    let status;

    if (child.error && child.error.code === "ETIMEDOUT") {
        status = `timed out after ${options.timeoutMs}ms`;
    } else if (child.error) {
        status = `could not start: ${child.error.message}`;
    } else if (child.signal) {
        status = `killed by ${child.signal}`;
    } else {
        status = `exit ${child.status}`;
    }

    let ok = !child.error && !child.signal && child.status === 0;

    if (ok) {

        const summary = summaryOf(child.stdout);

        if (!summary) {
            ok = false;
            status = "exit 0 without a \"N/N passed\" summary (did it stop early?)";
        } else if (summary.total === 0 || summary.passed !== summary.total) {
            ok = false;
            status = `exit 0 but its summary says ${summary.line}`;
        }
    }

    return {
        file: entry.file,
        ok,
        status,
        seconds,
        output
    };
}


function main() {

    const options = parseArguments(process.argv.slice(2));

    if (options.help) {
        process.stdout.write(fs.readFileSync(__filename, "utf8").split("*/")[0]);
        return 0;
    }

    let entries = options.packageFile
        ? testFiles(JSON.parse(fs.readFileSync(options.packageFile, "utf8")))
        : require("./test-groups").entries(options.group);

    const tracked = require("./tracked-files");
    const before = options.packageFile ? null : tracked.snapshot(ROOT);

    if (options.only) {
        entries = entries.filter(entry => entry.file.includes(options.only));
    }

    if (!entries.length) {
        throw new Error("no test files selected");
    }

    const started = Date.now();
    const results = [];
    const lines = [];

    const log = line => {
        lines.push(line);
        process.stdout.write(`${line}\n`);
    };

    log(`structured-ai tests on ${process.platform} (Node ${process.versions.node}), ${entries.length} files`);

    for (const entry of entries) {

        const result = runOne(entry, options);

        results.push(result);

        log(`${result.ok ? "ok  " : "FAIL"} ${entry.file} (${result.ok ? "" : `${result.status}, `}${result.seconds.toFixed(1)}s)`);
    }

    const touched = tracked.changed(before, tracked.snapshot(ROOT));

    if (touched.length) {
        results.push({ file: "(tracked files)", ok: false, status: "changed by the tests", seconds: 0, output: `the suite changed tracked files of the checkout:\n${touched.join("\n")}` });
    }

    const seconds = (Date.now() - started) / 1000;
    const failed = results.filter(result => !result.ok);
    const summaryLine = `${results.length - failed.length}/${results.length} passed in ${seconds.toFixed(1)}s`;
    const sections = failed.map(result => `----- ${result.file} (${result.status}) -----\n${digest(result.output)}`);

    log("");
    log(summaryLine);

    for (const section of sections) {
        log("");
        log(section);
    }

    /*
    | On GitHub Actions each failure also becomes an ::error annotation, so
    | the failing checks can be read from the checks API (and the PR page)
    | without downloading the job log or the artifact.
    */
    if (process.env.GITHUB_ACTIONS === "true") {
        for (const result of failed) {
            const escape = value => String(value).replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
            process.stdout.write(`::error title=${escape(`${result.file} (${result.status})`).replace(/[:,]/g, " ")}::${escape(digest(result.output, 40, 25).slice(0, 4000))}\n`);
        }
    }

    if (options.out) {

        /* failures first: the CI comment keeps only the start of this file */
        const report = [
            lines[0],
            ...failed.map(result => `FAIL ${result.file} (${result.status}, ${result.seconds.toFixed(1)}s)`),
            "",
            summaryLine,
            ...sections.map(section => `\n${section}`),
            "",
            "passed:",
            ...results.filter(result => result.ok).map(result => `ok   ${result.file} (${result.seconds.toFixed(1)}s)`)
        ];

        fs.writeFileSync(options.out, `${report.join("\n")}\n`, "utf8");
    }

    if (options.junit) {
        fs.writeFileSync(options.junit, junit(results, seconds), "utf8");
    }

    return failed.length === 0 ? 0 : 1;
}


if (require.main === module) {

    try {
        process.exitCode = main();
    } catch (error) {
        process.stderr.write(`run-tests: ${error.message}\n`);
        process.exitCode = 2;
    }
}


module.exports = { testFiles, parseArguments, junit, runOne, summaryOf, digest, canonicalTemp, childEnvironment };
