"use strict";

/*
|--------------------------------------------------------------------------
| Settings Resolver — EXECUTION_PLAN Phase 14
|--------------------------------------------------------------------------
|
| Priority: Session, Project, Global override, Global environment, System default.
| Resolution happens on every read so a console change is visible inside
| a loop that is already running.
|--------------------------------------------------------------------------
*/

const { coerce, definitionOf } = require("./SettingsSchema");
const { canProjectUse } = require("./ScopedSettings");


function resolve(key, overrides, env, { project, session } = {}) {

    const definition = definitionOf(key);
    if (canProjectUse(definition)) {
        if (session?.has(key)) return { definition, value: session.get(key), source: "session" };
        if (project?.has(key)) return { definition, value: project.get(key), source: "project" };
    }

    if (overrides.has(key)) {

        return {
            definition,
            value: overrides.get(key),
            source: "override"
        };

    }

    const raw = env[key];

    if (raw !== undefined && raw !== "") {

        return {
            definition,
            value: coerce(definition, raw),
            source: "environment"
        };

    }

    return {
        definition,
        value: coerce(definition, undefined),
        source: "default"
    };

}


module.exports = {
    resolve
};
