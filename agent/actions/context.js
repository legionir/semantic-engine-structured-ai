"use strict";

/*
|--------------------------------------------------------------------------
| Action-kit runtime bindings (EXECUTION_PLAN Phase 15)
|--------------------------------------------------------------------------
|
| The parser/validator modules must not require agent.js (that would be a
| cycle). Live registry, event bus and logLine are therefore injected by
| the facade after those closures exist. settings is the same singleton
| agent.js already uses the canonical agent/config store.
|--------------------------------------------------------------------------
*/

const storage = require("../config");

const state = {
    toolsOf: () => [],
    settings: storage,
    events: { emit() {} },
    logLine() {},
    /* review #18: null until the runtime binds its agent registry */
    isRegisteredAgent: null
};


function bind(deps) {

    if (!deps || typeof deps !== "object") {
        return;
    }

    if (typeof deps.toolsOf === "function") {
        state.toolsOf = deps.toolsOf;
    }

    if (deps.settings) {
        state.settings = deps.settings;
    }

    if (deps.events) {
        state.events = deps.events;
    }

    if (typeof deps.logLine === "function") {
        state.logLine = deps.logLine;
    }

    if (typeof deps.isRegisteredAgent === "function") {
        state.isRegisteredAgent = deps.isRegisteredAgent;
    }

}


module.exports = {
    bind,
    get toolsOf() {
        return state.toolsOf;
    },
    get settings() {
        return state.settings;
    },
    get events() {
        return state.events;
    },
    get logLine() {
        return state.logLine;
    },
    /*
    | true when `name` is an agent profile the runtime knows (the project's
    | agents included), false when it is not or the registry is unbound or
    | unreadable: a repair never assumes a registry it cannot see.
    */
    isRegisteredAgent(name) {
        if (typeof state.isRegisteredAgent !== "function" || typeof name !== "string") {
            return false;
        }
        try {
            return state.isRegisteredAgent(name.trim()) === true;
        } catch {
            return false;
        }
    }
};
