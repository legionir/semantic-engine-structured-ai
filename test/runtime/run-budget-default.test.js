"use strict";
const assert = require("assert");
const settings = require("../../agent/config");
assert.equal(settings.definitionOf("MAX_RUN_MS").default, 1800000);
console.log("  ok   MAX_RUN_MS defaults to 1800000");
console.log("1/1 passed");