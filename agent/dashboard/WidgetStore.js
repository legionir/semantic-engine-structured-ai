"use strict";

/*
|--------------------------------------------------------------------------
| Dashboard widgets
|--------------------------------------------------------------------------
|
| A widget is one JSON file in <workspace>/widgets/<id>.json. It
| says where its data comes from and which values to show; it never
| carries code, so a widget the agent wrote is as safe as one the
| operator wrote, and the browser keeps its strict CSP. The server reads
| the folder on every request, so adding, editing or deleting a file
| applies at once, without a restart.
|
|   {
|     "id": "bitcoin",                      file name, [a-z0-9-], ≤ 40
|     "title": "Bitcoin",
|     "section": "Markets",                 widgets are grouped by section
|     "order": 20,                          smaller first (sections too)
|     "source": { "url": "https://…", "refresh": 120 },   JSON over http(s)
|     "display": "block" | "list",          tiles, or one row per item
|     "items": "data.list",                 list only: the array to show
|     "limit": 5,                           list only
|     "fields": [
|       { "label": "Price", "path": "bitcoin.usd", "format": "currency",
|         "currency": "USD", "prefix": "", "suffix": "", "decimals": 0,
|         "map": { "0": "Clear" } }
|     ],
|     "text": "a note",                     a widget may be text only
|     "link": "https://…"                   opened from the title
|   }
|
| The first time the folder is created it is seeded with the samples next
| to this file (weather and Bitcoin); after that the folder is the user's.
*/

const fs = require("fs");
const path = require("path");
const AtomicFile = require("../persistence/AtomicFile");
const settings = require("../config");
const Layout = require("../projects/Layout");

const ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,39}$/;
const FORMATS = ["text", "number", "currency", "percent", "date", "time", "datetime", "relative"];
const DISPLAYS = ["block", "list"];
const SAMPLES_DIR = path.join(__dirname, "samples");
/* told after every save/remove, so an open home page redraws at once */
const listeners = new Set();

function changed(id) {
    for (const listener of listeners) {
        try { listener(id); } catch (error) {
            /* a listener's failure is its own */
            require("../runtime/LogStore").logs.warn("dashboard", `a widget change listener failed: ${error && error.message}`); /* plan D9 */
        }
    }
}
const LIMITS = { fields: 12, label: 60, title: 80, section: 40, text: 2000, url: 2000, path: 200, map: 100 };


/* <workspace>/widgets (agent/projects/Layout.js); <data home>/dashboard/widgets when one is given or set */
function dashboardDir(dataHome) {

    if (!dataHome && !settings.get("STRUCTURED_AI_DATA_HOME")) {
        return Layout.widgetsDir();
    }

    return path.join(dataHome || require("../projects/ProjectStore").resolveDataHome(), "dashboard", "widgets");
}


function invalid(message) {

    return Object.assign(new Error(message), { status: 400, invalid: true });
}


function text(value, max, name, required = false) {

    if (value === undefined || value === null || value === "") {
        if (required) throw invalid(`${name} is required`);
        return undefined;
    }

    if (typeof value !== "string") throw invalid(`${name} must be a string`);

    const trimmed = value.trim();

    if (trimmed.length > max) throw invalid(`${name} is longer than ${max} characters`);
    if (required && !trimmed) throw invalid(`${name} is required`);

    return trimmed || undefined;
}


function httpUrl(value, name) {

    const raw = text(value, LIMITS.url, name);

    if (!raw) return undefined;

    let parsed;

    try {
        parsed = new URL(raw);
    } catch {
        throw invalid(`${name} is not a URL`);
    }

    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
        throw invalid(`${name} must be http or https`);
    }

    if (parsed.username || parsed.password) {
        throw invalid(`${name} must not carry a user name or password`);
    }

    return parsed.toString();
}


function field(raw, index) {

    const name = `fields[${index}]`;

    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        throw invalid(`${name} must be an object`);
    }

    const format = raw.format === undefined ? "text" : raw.format;

    if (!FORMATS.includes(format)) {
        throw invalid(`${name}.format must be one of ${FORMATS.join(", ")}`);
    }

    const out = {
        label: text(raw.label, LIMITS.label, `${name}.label`, true),
        path: text(raw.path, LIMITS.path, `${name}.path`, true),
        format
    };

    /* kept as written: " km/h" needs its space */
    for (const key of ["prefix", "suffix"]) {
        if (raw[key] === undefined || raw[key] === null || raw[key] === "") continue;
        if (typeof raw[key] !== "string" || raw[key].length > 16) throw invalid(`${name}.${key} must be a string of at most 16 characters`);
        out[key] = raw[key];
    }

    if (raw.currency !== undefined) {
        const currency = text(raw.currency, 3, `${name}.currency`);
        if (currency && !/^[A-Za-z]{3}$/.test(currency)) throw invalid(`${name}.currency must be a 3-letter code`);
        if (currency) out.currency = currency.toUpperCase();
    }

    if (raw.decimals !== undefined) {
        if (!Number.isInteger(raw.decimals) || raw.decimals < 0 || raw.decimals > 8) {
            throw invalid(`${name}.decimals must be a whole number from 0 to 8`);
        }
        out.decimals = raw.decimals;
    }

    if (raw.signed !== undefined) out.signed = raw.signed === true;

    if (raw.map !== undefined) {
        if (!raw.map || typeof raw.map !== "object" || Array.isArray(raw.map)) {
            throw invalid(`${name}.map must be an object of value → text`);
        }
        const entries = Object.entries(raw.map);
        if (entries.length > LIMITS.map) throw invalid(`${name}.map has more than ${LIMITS.map} entries`);
        out.map = Object.fromEntries(entries.map(([key, value]) => [String(key).slice(0, 40), String(value).slice(0, LIMITS.label)]));
    }

    return out;
}


/* A complete, normalised widget, or a 400 naming the first problem. */
function validate(raw, idHint) {

    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        throw invalid("a widget must be a JSON object");
    }

    const id = raw.id === undefined ? idHint : raw.id;

    if (typeof id !== "string" || !ID_PATTERN.test(id)) {
        throw invalid("id must be 1-40 characters of a-z, 0-9 and -, starting with a letter or digit");
    }

    if (idHint && id !== idHint) {
        throw invalid(`id "${id}" does not match "${idHint}"`);
    }

    const display = raw.display === undefined ? "block" : raw.display;

    if (!DISPLAYS.includes(display)) {
        throw invalid(`display must be one of ${DISPLAYS.join(", ")}`);
    }

    const widget = {
        id,
        title: text(raw.title, LIMITS.title, "title", true),
        section: text(raw.section, LIMITS.section, "section") || "Widgets",
        order: Number.isFinite(raw.order) ? Math.trunc(raw.order) : 100,
        display
    };

    if (raw.source !== undefined) {

        if (!raw.source || typeof raw.source !== "object" || Array.isArray(raw.source)) {
            throw invalid("source must be an object with a url");
        }

        const refresh = raw.source.refresh === undefined ? 300 : raw.source.refresh;

        if (!Number.isInteger(refresh) || refresh < 15 || refresh > 86400) {
            throw invalid("source.refresh must be seconds, from 15 to 86400");
        }

        widget.source = {
            url: httpUrl(raw.source.url, "source.url"),
            refresh
        };

        if (!widget.source.url) throw invalid("source.url is required");
    }

    const fields = raw.fields === undefined ? [] : raw.fields;

    if (!Array.isArray(fields)) throw invalid("fields must be an array");
    if (fields.length > LIMITS.fields) throw invalid(`a widget shows at most ${LIMITS.fields} fields`);

    widget.fields = fields.map(field);

    if (display === "list") {
        widget.items = text(raw.items, LIMITS.path, "items");
        if (raw.limit !== undefined && (!Number.isInteger(raw.limit) || raw.limit < 1 || raw.limit > 50)) {
            throw invalid("limit must be a whole number from 1 to 50");
        }
        widget.limit = raw.limit || 10;
    }

    const note = text(raw.text, LIMITS.text, "text");
    if (note) widget.text = note;

    const link = httpUrl(raw.link, "link");
    if (link) widget.link = link;

    if (widget.source && widget.fields.length === 0) {
        throw invalid("a widget with a source needs at least one field to show");
    }

    if (!widget.source && !widget.text) {
        throw invalid("a widget needs a source (with fields) or a text");
    }

    return widget;
}


/* first-use seeding per folder, shared by calls that arrive together */
const seeding = new Map();


function seedIfNew(dir) {

    if (!seeding.has(dir)) {
        const pending = seedOnce(dir);
        seeding.set(dir, pending);
        const forget = () => seeding.delete(dir);
        pending.then(forget, forget);
    }

    return seeding.get(dir);
}


async function seedOnce(dir) {

    /* first use: the folder itself is missing, so the samples are copied in.
       Checking the folder (not its parent) is what makes seeding fire on a
       normal first install where the data root already exists. */
    const dirExisted = fs.existsSync(dir);

    await fs.promises.mkdir(dir, { recursive: true });

    if (dirExisted) {
        return;
    }

    for (const name of await fs.promises.readdir(SAMPLES_DIR)) {
        if (name.endsWith(".json")) {
            /* never over a widget another process wrote meanwhile */
            await fs.promises.copyFile(path.join(SAMPLES_DIR, name), path.join(dir, name), fs.constants.COPYFILE_EXCL)
                .catch(error => { if (error.code !== "EEXIST") throw error; });
        }
    }
}


/* Every widget in the folder, valid ones sorted, broken ones reported. */
async function list(options = {}) {

    const dir = dashboardDir(options.dataHome);

    await seedIfNew(dir);

    const widgets = [];
    const errors = [];

    for (const name of (await fs.promises.readdir(dir)).sort()) {

        if (!name.endsWith(".json")) continue;

        const id = name.slice(0, -5);

        try {
            const raw = JSON.parse(await fs.promises.readFile(path.join(dir, name), "utf8"));
            widgets.push(validate(raw, id));
        } catch (error) {
            errors.push({ file: name, error: error instanceof SyntaxError ? `not valid JSON: ${error.message}` : error.message });
        }
    }

    widgets.sort((a, b) => a.order - b.order || a.title.localeCompare(b.title));

    return { dir, widgets, errors };
}


/* The widgets grouped by section, a section placed by its first widget. */
function sections(widgets) {

    const groups = new Map();

    for (const widget of widgets) {
        if (!groups.has(widget.section)) groups.set(widget.section, []);
        groups.get(widget.section).push(widget);
    }

    return [...groups].map(([name, items]) => ({ name, widgets: items }));
}


async function get(id, options = {}) {

    if (typeof id !== "string" || !ID_PATTERN.test(id)) return null;

    const { widgets } = await list(options);

    return widgets.find(widget => widget.id === id) || null;
}


async function save(raw, options = {}) {

    const widget = validate(raw, options.id);
    const dir = dashboardDir(options.dataHome);

    await seedIfNew(dir);

    /* plan D1: unique temp name, writes to one widget queued in order */
    await AtomicFile.writeFileAsync(path.join(dir, `${widget.id}.json`), `${JSON.stringify(widget, null, 2)}\n`);

    changed(widget.id);

    return widget;
}


async function remove(id, options = {}) {

    if (typeof id !== "string" || !ID_PATTERN.test(id)) {
        throw invalid("unknown widget id");
    }

    const file = path.join(dashboardDir(options.dataHome), `${id}.json`);

    try {
        await fs.promises.unlink(file);
        changed(id);
        return true;
    } catch (error) {
        if (error.code === "ENOENT") return false;
        throw error;
    }
}


module.exports = {
    onChange: listener => { listeners.add(listener); return () => listeners.delete(listener); },
    ID_PATTERN,
    dashboardDir,
    validate,
    list,
    sections,
    get,
    save,
    remove
};
