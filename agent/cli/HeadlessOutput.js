"use strict";

/*
|--------------------------------------------------------------------------
| Headless output for CI (roadmap P3-07)
|--------------------------------------------------------------------------
|
| agent --json-schema result.schema.json "task"
|
|   The task gets one more paragraph: the final answer must be a JSON
|   value matching the schema. The answer is parsed (a ```json fence is
|   accepted), validated, and printed on stdout as JSON on its own:
|
|     valid     the value, exit 0
|     invalid   {"error": ..., "violations": [...], "raw": ...}, exit 3
|               (SCHEMA): the run finished but its output is unusable
|
| Exit codes of a headless run (agent --help lists them):
|
|   0 success   1 failed   2 usage   3 output does not match --json-schema
|   4 budget reached (time, MAX_RUN_COST_USD / --max-cost)   130 cancelled
|
| Validation is offline JSON Schema Draft 7 (default if $schema is
| omitted), with Ajv's OpenAPI nullable support. Local references resolve;
| external references and unsupported keywords/formats are rejected.
|--------------------------------------------------------------------------
*/

const fs = require("fs");
const compiled = new WeakMap();

function compile(schema) {

    if (typeof schema === "boolean") return () => schema ? [] : ["$: no value is allowed here"];
    if (!schema || typeof schema !== "object" || Array.isArray(schema)) throw new Error("expected a schema object or boolean");
    if (compiled.has(schema)) return compiled.get(schema);

    const Ajv = require("ajv");
    // Do not load external schemas or let validation modify the value.
    const validator = new Ajv({ allErrors: true, strictSchema: true, ownProperties: true, logger: false }).compile(schema);
    const check = value => validator(value) ? [] : validator.errors.map(error => `${error.instancePath || "$"} ${error.message}`);
    compiled.set(schema, check);
    return check;
}


function validate(value, schema) {

    return compile(schema)(value);
}


function loadSchema(file) {

    let text;

    try {
        text = fs.readFileSync(file, "utf8");
    } catch (error) {
        throw new Error(`--json-schema: cannot read ${file}: ${error.message}`);
    }

    try {
        const schema = JSON.parse(text);
        compile(schema);
        return schema;
    } catch (error) {
        throw new Error(`--json-schema: ${file} is not a supported JSON Schema: ${error.message}`);
    }
}


function taskWithSchema(task, schema) {

    return [
        task,
        "",
        "Output contract: when you finish, the content of your final response must be ONLY a JSON value that matches this JSON Schema - no prose, no Markdown fence:",
        JSON.stringify(schema)
    ].join("\n");
}


/* the JSON value of a final answer's text, or throws */
function extractJson(text) {

    const raw = String(text ?? "").trim();
    const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(raw);
    const body = fenced ? fenced[1] : raw;

    try {
        return JSON.parse(body);
    } catch {
        throw new Error("the final answer is not JSON");
    }
}


/* { ok, value?, violations?, error?, raw } for a finished run's action */
function checkOutput(action, schema) {

    const raw = action && action.response ? action.response.content : null;

    if (action && action.error) {
        return { ok: false, error: `the run failed: ${typeof action.error === "string" ? action.error : JSON.stringify(action.error)}`, raw };
    }

    let value;

    try {
        value = extractJson(raw);
    } catch (error) {
        return { ok: false, error: error.message, raw };
    }

    const violations = validate(value, schema);

    return violations.length === 0
        ? { ok: true, value, raw }
        : { ok: false, error: "the final answer does not match the schema", violations, value, raw };
}


/* a stopped run's limit, from the error or the action: "budget" or null */
function budgetStop(errorOrAction) {

    const reason = errorOrAction && (errorOrAction.cancelledReason || errorOrAction.stop_reason);

    if (reason === "deadline" || reason === "cost_cap" || reason === "token_cap") return "budget";

    const text = String(
        (errorOrAction && (errorOrAction.message || (typeof errorOrAction.error === "string" ? errorOrAction.error : errorOrAction.error?.message))) || ""
    );

    return /\((?:deadline|cost_cap|token_cap)\)|run budget of|cost cap of|token budget of/.test(text) ? "budget" : null;
}


module.exports = { validate, loadSchema, taskWithSchema, extractJson, checkOutput, budgetStop };
