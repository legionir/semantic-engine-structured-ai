"use strict";

/*
|--------------------------------------------------------------------------
| Action Normalizer (EXECUTION_PLAN Phase 15)
|--------------------------------------------------------------------------
|
| Argument shape normalisation used both while reading a model answer and
| later when the runtime graph executes a call. Behaviour is identical to
| the historical helpers in agent.js.
|--------------------------------------------------------------------------
*/

const ctx = require("./context");


function parseArguments(value, toolName) {

    if (
        value &&
        typeof value === "object" &&
        !Array.isArray(value)
    ) {
        return value;
    }

    if (typeof value === "string") {

        if (value.trim() === "") {
            return {};
        }

        try {

            const parsed =
                JSON.parse(value);

            if (
                parsed &&
                typeof parsed === "object" &&
                !Array.isArray(parsed)
            ) {
                return parsed;
            }

            throw new Error("not an object");

        } catch {

            throw new Error(
                `Arguments for "${toolName}" are a string that is not a JSON object.`
            );
        }
    }

    return {};
}


/*
| Required tool arguments are checked BEFORE the policy/approval step so a
| call that cannot run never burns a human approval (R1) and never dies
| inside the tool with a misleading message (R2). The returned list is
| empty when the call is executable.
*/

function missingRequiredArguments(name, args) {

    const declared =
        ctx.toolsOf().find(
            tool => tool.function.name === name
        );

    const required =
        declared?.function?.parameters?.required;

    if (!Array.isArray(required) || required.length === 0) {

        return [];
    }

    const provided =
        args && typeof args === "object" && !Array.isArray(args)
            ? args
            : {};

    return required.filter(
        field =>
            !Object.prototype.hasOwnProperty.call(provided, field) ||
            provided[field] === undefined ||
            provided[field] === null ||
            (typeof provided[field] === "string" && provided[field].trim() === "")
    );
}


/*
| R1/R2: the gate lives with the normalizer so every caller shares one
| message. It throws, so a call that cannot run never reaches policy,
| approval or the tool itself, and the wording feeds the correction loop,
| which turns it into repair guidance for the model.
*/

function assertRequiredArguments(name, args) {

    const missing = missingRequiredArguments(name, args);

    if (missing.length > 0) {

        throw new Error(
            `Missing required argument(s) for "${name}": ${missing.join(", ")}. Resend this exact call with every required argument filled; the tool cannot run without them.`
        );
    }
}


function keepDeclaredArguments(name, args) {

    const declared =
        ctx.toolsOf().find(
            tool => tool.function.name === name
        );

    const properties =
        declared?.function?.parameters?.properties;

    if (!properties) {

        return { arguments: args, dropped: [] };
    }

    const kept = {};
    const dropped = [];

    for (const [key, value] of Object.entries(args)) {

        if (Object.prototype.hasOwnProperty.call(properties, key)) {

            kept[key] = value;

            continue;
        }

        dropped.push(key);
    }

    return { arguments: kept, dropped };
}


module.exports = {
    parseArguments,
    missingRequiredArguments,
    assertRequiredArguments,
    keepDeclaredArguments
};
