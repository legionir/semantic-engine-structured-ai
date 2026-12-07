"use strict";

const assert = require("assert");
const strictSchema = require("../../agent/schema/response_format.strict.json").json_schema.schema;
const delegation = strictSchema.properties.delegations.anyOf[0].items;

function allowsNull(property) {
    return property.anyOf.some(branch => branch.type === "null");
}

assert.ok(delegation.required.includes("plan_step_id"));
assert.ok(delegation.required.includes("acceptance_criteria"));
assert.ok(allowsNull(delegation.properties.plan_step_id));
assert.ok(allowsNull(delegation.properties.acceptance_criteria));

console.log("4/4 strict delegation schema checks passed");
