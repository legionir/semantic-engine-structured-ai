"use strict";

const fs = require("fs");
const path = require("path");
const { EventEmitter } = require("events");
const { AsyncLocalStorage } = require("node:async_hooks");
const AtomicFile = require("../persistence/AtomicFile");

const { DEFINITIONS, coerce, definitionOf } = require("./SettingsSchema");
const { resolve } = require("./SettingsResolver");
const { diagnosticKeys, parse: scopedValue, toDiagnosticProject, toSession } = require("./ScopedSettings");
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
let openedProject = new Map();
let invocation = new Map();
const activeProject = new AsyncLocalStorage();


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


function globalSetting(key) {
    loadOverrides();
    return resolve(key, overrides, process.env);
}

function activeSetting(key) {
    loadOverrides();
    return resolve(key, overrides, process.env, { project: activeProject.getStore() ?? openedProject, session: invocation });
}

function get(key) { return activeSetting(key).value; }
function sourceOf(key) { return activeSetting(key).source; }

// WorkspaceProfile is the only caller. Its map is screened by WorkspaceTrust
// and validated before becoming active. Opening it is deliberately not a write.
function useOpenedProject(values) {
    const previous = openedProject;
    openedProject = new Map(values);
    for (const key of new Set([...previous.keys(), ...openedProject.keys()])) {
        if (previous.get(key) !== openedProject.get(key)) bus.emit("change", { key, scope: "project" });
    }
}

function withProjectSettings(values, fn) {
    // Null means the exact, currently opened legacy workspace. An empty
    // object means a different scope with no lower-layer values.
    return activeProject.run(values === null ? openedProject : toDiagnosticProject(values), fn);
}

function useInvocation(values) {
    invocation = toSession(values);
    return [...invocation.keys()];
}

const resolutionLayer = { default: "system", environment: "global", override: "global", project: "project", session: "session" };

function explain(read) {
    return diagnosticKeys.map(key => {
        try {
            const { value, source, definition } = read(key);
            // Persisted legacy Global overrides are not necessarily typed.
            if (typeof value !== definition.type || scopedValue(key, value) === undefined) {
                return { key, source, invalid: true };
            }
            return { key, value, source, layer: resolutionLayer[source] };
        } catch {
            return { key, invalid: true }; // No raw invalid environment value.
        }
    });
}

function explainConfiguration(project, session) {
    loadOverrides();
    const layers = { project: toDiagnosticProject(project), session: toSession(session) };
    return explain(key => resolve(key, overrides, process.env, layers));
}

function explainActiveConfiguration() {
    return explain(activeSetting);
}


function set(key, value) {

    const definition = definitionOf(key);

    if (definition.fixed) {

        throw new Error(
            `${key} is fixed for the lifetime of the process and cannot be changed at runtime.`
        );

    }

    const previous = globalSetting(key).value;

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
    openedProject.delete(key);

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

    const previous = globalSetting(key).value;

    const next = new Map(overrides);
    next.delete(key);
    replaceOverrides(next);
    openedProject.delete(key);

    const value = globalSetting(key).value;

    bus.emit("change", {
        key,
        previous,
        value,
        reset: true
    });

    return value;

}


function describe(definition) {

    const { value, source } = globalSetting(definition.key);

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
            source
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
    useOpenedProject,
    withProjectSettings,
    useInvocation,
    explainConfiguration,
    explainActiveConfiguration,
    definitionOf,
    definitions: DEFINITIONS,
    maskSecret
};
