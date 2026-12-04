"use strict";

/*
|--------------------------------------------------------------------------|
| Usage guidance on a failed tool result
|--------------------------------------------------------------------------|
|
| A tool that failed owes the model more than the error: the way the tool
| was meant to be called, so the next attempt is correct instead of a
| second guess. The guidance is built from the same declaration the model
| is given up front (the live catalogue, else the static registry) and
| travels on the failed result as `guidance`, where the tool message is
| the only place the model reliably reads.
|
| It never appears on success and never on a skipped call — a skip is not
| the tool's fault and the reason is already on the result.
|--------------------------------------------------------------------------|
*/

const { toolsOf } = require("../actions/context");
const registry = require("../registry/tools.json");


function declarations() {

    const live = typeof toolsOf === "function" ? toolsOf() : [];

    if (Array.isArray(live) && live.length > 0) {
        return live;
    }

    return Array.isArray(registry) ? registry : Object.values(registry);
}


function declaration(name) {

    const found = declarations().find(tool => tool && tool.function && tool.function.name === name);

    return found ? found.function : null;
}


function clip(text, limit) {

    const value = String(text || "").replace(/\s+/g, " ").trim();

    return value.length > limit ? `${value.slice(0, limit - 1)}…` : value;
}


/*
| One short block: what the tool does, then every parameter with its
| requirement and purpose. Null when the catalogue does not know the
| tool (nothing honest to say).
*/
function usageGuide(name) {

    const fn = declaration(name);

    if (!fn) {
        return null;
    }

    const parameters = fn.parameters && typeof fn.parameters === "object" ? fn.parameters : {};
    const required = new Set(Array.isArray(parameters.required) ? parameters.required : []);
    const properties = parameters.properties && typeof parameters.properties === "object" ? parameters.properties : {};

    const lines = [];

    const description = clip(fn.description, 300);

    if (description) {
        lines.push(description);
    }

    const params = Object.entries(properties).map(([key, spec]) => {
        const detail = spec && spec.description ? clip(spec.description, 140) : "";
        return `${key}${required.has(key) ? " (required)" : ""}${detail ? ` — ${detail}` : ""}`;
    });

    if (params.length > 0) {
        lines.push(`Parameters: ${params.join("; ")}`);
    }

    if (lines.length === 0) {
        return null;
    }

    return lines.join("\n");
}


module.exports = { usageGuide };
