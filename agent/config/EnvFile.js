"use strict";

/*
|--------------------------------------------------------------------------
| .env file
|--------------------------------------------------------------------------
|
| Before anything reads a setting, the command line loads one dotenv file
| into the environment:
|
|   AGENT_ENV_FILE   when set, that file (it must exist), and only it;
|                    "none" loads nothing (the test runner sets it);
|   otherwise        <install folder>/.env, beside package.json, if any.
|
| A variable already in the environment always wins: the file fills in
| only what the shell, systemd or docker did not set. Values set in the
| console's Settings are stored separately and override both.
|
| A workspace's own .env is never read, on purpose: opening a cloned
| repository must not be able to point the agent at another model
| endpoint (and hand it your API key) or loosen its policy.
|
| Format: KEY=value per line, optional `export `, # comments, values in
| single quotes (literal) or double quotes (\n, \t, \" and \\ escapes);
| an unquoted value ends at " #".
|--------------------------------------------------------------------------
*/

const fs = require("fs");
const path = require("path");

const INSTALL_ROOT = path.resolve(__dirname, "..", "..");
const LINE = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)?$/;

/* what load() did, for doctor: { file, keys, skipped, ignored } or null */
let last = null;

/*
| Variables that are no longer read. AGENT_MODEL used to be a global
| model fallback; an explicit provider is now the only source of truth
| (a layer model, or the CLI's --model for one session, MAIN only). A
| .env (or environment) that still sets it gets ONE warning per process
| and a doctor line — never a silent fallback.
*/
const IGNORED_KEYS = Object.freeze({
    AGENT_MODEL: "it is ignored: set ENDPOINT_MAIN_MODEL (LLM settings → Layers) or pass --model for one session"
});

let warnedIgnored = false;


/* [{ key, where, reason }] for the ignored variables the file or the environment set */
function ignoredSettings(env = process.env, result = last) {

    const found = [];

    for (const [key, reason] of Object.entries(IGNORED_KEYS)) {
        if (result && Array.isArray(result.ignored) && result.ignored.includes(key)) {
            found.push({ key, where: result.file, reason });
        } else if (env[key] !== undefined && env[key] !== "") {
            found.push({ key, where: "the environment", reason });
        }
    }

    return found;
}


/* one stderr line per process for each ignored variable; → the lines written */
function warnIgnoredOnce({ env = process.env, write = text => process.stderr.write(text) } = {}) {

    if (warnedIgnored) return [];

    const found = ignoredSettings(env);

    if (found.length === 0) return [];

    warnedIgnored = true;

    const lines = found.map(item => `agent: warning: ${item.key} in ${item.where} — ${item.reason}\n`);

    for (const line of lines) write(line);

    return lines;
}


function unquote(raw) {

    const value = String(raw || "").trim();

    if (value.startsWith("'")) {
        const end = value.indexOf("'", 1);
        return end > 0 ? value.slice(1, end) : value.slice(1);
    }

    if (value.startsWith("\"")) {
        let out = "";
        for (let index = 1; index < value.length; index++) {
            const char = value[index];
            if (char === "\"") return out;
            if (char === "\\" && index + 1 < value.length) {
                const next = value[++index];
                out += next === "n" ? "\n" : next === "t" ? "\t" : next === "r" ? "\r" : next;
            } else {
                out += char;
            }
        }
        return out;
    }

    const comment = value.search(/\s#/);
    return (comment >= 0 ? value.slice(0, comment) : value).trim();
}


/* { KEY: "value" } from the text of a .env file; malformed lines are skipped */
function parse(text) {

    const result = {};
    const lines = String(text || "").replace(/^\uFEFF/, "").split(/\r\n|\n|\r/);

    for (let index = 0; index < lines.length; index++) {

        const line = lines[index];
        if (!line.trim() || line.trim().startsWith("#")) continue;

        const match = LINE.exec(line);
        if (!match) continue;

        let raw = match[2] || "";

        /* a double-quoted value may run over several lines */
        if (/^\s*"/.test(raw)) {
            while (!/^\s*"(?:\\.|[^"\\])*"/.test(raw) && index + 1 < lines.length) raw += `\n${lines[++index]}`;
        }

        result[match[1]] = unquote(raw);
    }

    return result;
}


function defaultFile(env = process.env) {

    const explicit = String(env.AGENT_ENV_FILE || "").trim();
    if (explicit.toLowerCase() === "none") return null;
    return explicit ? { file: path.resolve(explicit), required: true } : { file: path.join(INSTALL_ROOT, ".env"), required: false };
}


/*
| Loads the file into env (process.env by default) without replacing a
| variable that is already set. → { file, keys: [loaded], skipped: [already set] }
| or null when there is no file. A named file that is missing throws.
*/
function load({ env = process.env, file, required } = {}) {

    const target = file ? { file: path.resolve(file), required: required !== false } : defaultFile(env);

    if (!target || !fs.existsSync(target.file)) {
        if (target && target.required) throw new Error(`AGENT_ENV_FILE names ${target.file}, which does not exist`);
        last = null;
        return null;
    }

    const values = parse(fs.readFileSync(target.file, "utf8"));
    const keys = [];
    const skipped = [];

    for (const [key, value] of Object.entries(values)) {
        if (env[key] !== undefined) {
            skipped.push(key);
            continue;
        }
        env[key] = value;
        keys.push(key);
    }

    const ignored = Object.keys(values).filter(key => Object.prototype.hasOwnProperty.call(IGNORED_KEYS, key));

    last = { file: target.file, keys, skipped, ignored };
    return last;
}


function loaded() {

    return last;
}


function resetWarnings() {

    warnedIgnored = false;
}


module.exports = { parse, load, loaded, defaultFile, ignoredSettings, warnIgnoredOnce, resetWarnings, IGNORED_KEYS, INSTALL_ROOT };
