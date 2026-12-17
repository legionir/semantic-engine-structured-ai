"use strict";

const fs = require("fs");
const path = require("path");
const { EventEmitter } = require("events");
const AtomicFile = require("../persistence/AtomicFile");

const { DEFINITIONS, coerce, definitionOf } = require("./SettingsSchema");
const { resolve } = require("./SettingsResolver");
const { maskSecret, maskUrlPassword, restoreUrlPassword } = require("./SecretMasker");


/* what leaves the store for the console, logs and snapshots */
function shown(definition, value) {

    if (definition.deploymentOnly) return null;

    if (definition.secret) return maskSecret(value);
    if (definition.format === "proxy-url") return maskUrlPassword(value);

    return value;
}


/*
|--------------------------------------------------------------------------
| Settings Store — EXECUTION_PLAN Phase 14
|--------------------------------------------------------------------------
|
| The live map of overrides plus the public get/set/reset/snapshot API.
| All runtime configuration reads go through this canonical store.
|--------------------------------------------------------------------------
*/

const bus = new EventEmitter();

bus.setMaxListeners(64);

let overrides = new Map();


/*
| Console-saved overrides survive a restart: every set/reset rewrites
| <data home>/settings-overrides.json (an atomic temp+rename write, mode
| 600 — the same home that already holds mcp-overrides.json). Only the
| live override map is written, never defaults or environment values, and
| an unreadable or absent file simply means "no overrides". The path
| resolves lazily on first use: ProjectStore itself reads settings, so
| the require must not run while this module (or config/index) loads.
*/
let overridesLoaded = false;


function overridesPath() {

    return path.join(
        require("../projects/ProjectStore").resolveDataHome(),
        "settings-overrides.json"
    );

}


function loadOverrides() {

    if (overridesLoaded) return;
    overridesLoaded = true;

    try {
        const raw = JSON.parse(fs.readFileSync(overridesPath(), "utf8"));
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) return;

        const known = new Map(DEFINITIONS.map(definition => [definition.key, definition]));
        for (const [key, value] of Object.entries(raw)) {
            const definition = known.get(key);
            if (definition && !definition.fixed) overrides.set(key, value);
        }
    } catch {
        /* absent or unreadable: the defaults stand */
    }

}


function replaceOverrides(next) {

    try {
        AtomicFile.writeFile(
            overridesPath(),
            `${JSON.stringify(Object.fromEntries(next), null, 2)}\n`,
            { mode: 0o600, syncDir: true }
        );
    } catch {
        /* Do not echo the underlying error: it can contain private paths. */
        const failure = new Error("Settings could not be saved to disk; no change was applied.");
        failure.code = "SETTINGS_PERSIST_FAILED";
        failure.status = 500;
        throw failure;
    }

    overrides = next;
}


function get(key) {

    loadOverrides();

    return resolve(key, overrides, process.env).value;

}


function sourceOf(key) {

    loadOverrides();

    return resolve(key, overrides, process.env).source;

}


function set(key, value) {

    const definition = definitionOf(key);

    if (definition.fixed) {

        throw new Error(
            `${key} is fixed for the lifetime of the process and cannot be changed at runtime.`
        );

    }

    const previous = get(key);

    /*
    | A secret saved as empty stays empty (Clear in the console), even when
    | its default is a placeholder; elsewhere "" still means the default.
    */
    const coerced =
        definition.secret && value === ""
            ? ""
            : coerce(
                definition,
                definition.format === "proxy-url" ? restoreUrlPassword(value, previous) : value
            );

    const next = new Map(overrides);
    next.set(key, coerced);
    replaceOverrides(next);

    bus.emit("change", {
        key,
        previous,
        value: coerced
    });

    return coerced;

}


function reset(key) {

    const definition = definitionOf(key);

    if (definition.fixed) {

        throw new Error(
            `${key} is fixed and was never overridden.`
        );

    }

    const previous = get(key);

    const next = new Map(overrides);
    next.delete(key);
    replaceOverrides(next);

    const value = get(key);

    bus.emit("change", {
        key,
        previous,
        value
    });

    return value;

}


function describe(definition) {

    const value = get(definition.key);

    return {
        key:
            definition.key,

        group:
            definition.group,

        type:
            definition.type,

        values:
            definition.values,

        min:
            definition.min,

        max:
            definition.max,

        fixed:
            Boolean(definition.fixed),

        secret:
            Boolean(definition.secret),

        format:
            definition.format,

        description:
            definition.description,

        default:
            definition.secret
                ? null
                : definition.default,

        value:
            shown(definition, value),

        source:
            sourceOf(definition.key)
    };

}


function all() {

    return DEFINITIONS.filter(definition => !definition.deploymentOnly).map(describe);

}


function snapshot() {

    return Object.fromEntries(
        DEFINITIONS
            .filter(definition => !definition.secret && !definition.deploymentOnly)
            .map(
                definition => [
                    definition.key,
                    shown(definition, get(definition.key))
                ]
            )
    );

}


module.exports = {
    bus,
    get,
    set,
    reset,
    all,
    describe,
    snapshot,
    sourceOf,
    definitionOf,
    definitions: DEFINITIONS,
    maskSecret
};
