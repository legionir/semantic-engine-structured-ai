"use strict";

/*
| Item 8: the doctor checks the configured providers and the model each
| role runs on — not AGENT_BASE_URL on its own, and with no table of
| vendor default URLs of its own.
*/

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const test = require("node:test");

const REPO = path.resolve(__dirname, "..", "..");
const { endpointCheck, roleModelChecks } = require(path.join(REPO, "agent", "cli", "ServerDoctor"));

const store = values => ({ get: key => values[key] ?? null });
const PROVIDERS = JSON.stringify([{ id: "numes", type: "openai-compatible", baseUrl: "https://numes.example/v1", apiKey: "" }]);


test("every role's model, source and provider in one line", () => {
    const line = roleModelChecks(store({ PROVIDERS, ENDPOINT_MAIN_MODEL: "numes/big", ENDPOINT_SUMMARY_MODEL: "numes/deepseek/x" }));
    assert.equal(line.status, "ok", line.detail);
    assert.match(line.detail, /MAIN: numes\/big \(layer\) → numes/);
    assert.match(line.detail, /L1: numes\/big \(inherited:MAIN\) → numes/);
    assert.match(line.detail, /SUMMARY: numes\/deepseek\/x \(layer\) → numes/);
});


test("an unknown provider prefix or a bare model without an endpoint fails, naming the role", () => {
    const unknown = roleModelChecks(store({ PROVIDERS, ENDPOINT_MAIN_MODEL: "numes/big", ENDPOINT_SUMMARY_MODEL: "other/x" }));
    assert.equal(unknown.status, "fail");
    assert.match(unknown.detail, /SUMMARY.*unknown provider id "other"/);

    const bare = roleModelChecks(store({ PROVIDERS, ENDPOINT_MAIN_MODEL: "plain" }));
    assert.equal(bare.status, "fail");
    assert.match(bare.detail, /MAIN.*No endpoint for role MAIN/);

    const none = roleModelChecks(store({ PROVIDERS }));
    assert.equal(none.status, "warn");
    assert.match(none.detail, /MAIN has no model/);
});


test("with providers only, AGENT_BASE_URL is not probed and no vendor default is invented", async () => {
    const result = await endpointCheck(
        store({ PROVIDERS, ENDPOINT_MAIN_MODEL: "numes/big", AGENT_PROVIDER: "openai-compatible" }),
        { fetchImpl: () => assert.fail("no primary endpoint to probe") }
    );
    assert.equal(result, null, "nothing runs on a primary endpoint, so there is no line");

    const source = fs.readFileSync(path.join(REPO, "agent", "cli", "ServerDoctor.js"), "utf8");
    assert.ok(!/api\.openai\.com|generativelanguage|openrouter\.ai/.test(source), "no table of default URLs in the doctor");
});
