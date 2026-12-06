"use strict";

/*
| There is no default model any more: a role with nothing configured
| refuses to run ("No model is configured for role MAIN"). A test that
| drives a run against a stub endpoint names a model for every layer,
| so the main agent, its sub-agents and the summariser all have one.
|
|   require("../helpers/test-models").useTestModels();          // process.env
|   spawn(node, args, { env: { ...process.env, ...testModels() } })
*/

const ROLES = ["MAIN", "L1", "L2", "L3", "SUMMARY"];


function testModels(model = "test-model") {

    const env = {};

    for (const role of ROLES) {
        env[`ENDPOINT_${role}_MODEL`] = model;
    }

    return env;
}


function useTestModels(model = "test-model", env = process.env) {

    Object.assign(env, testModels(model));

    return env;
}


module.exports = { ROLES, testModels, useTestModels };
