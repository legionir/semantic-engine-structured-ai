"use strict";

/*
|--------------------------------------------------------------------------
| Action Parser (EXECUTION_PLAN Phase 15)
|--------------------------------------------------------------------------
|
| Reads a provider response into the internal action envelope: structured
| JSON, fenced JSON, or a native tool-call payload. readModelAction is the
| orchestration entry: parse → repair → validate, tagging every model fault.
|--------------------------------------------------------------------------
*/

const ctx = require("./context");
const {
    modelResponseError,
    isModelResponseError,
    responsePreview,
    truncatedResponseError
} = require("./ActionErrors");
const { repairStructuredAction, salvageActionFromProse } = require("./ResponseRepair");
const { adaptNativeToolCalls } = require("./NativeToolCallAdapter");
const { validateAction } = require("./ActionValidator");
const shapes = require("./ActionShapes");
const { emptyAnswerError } = require("./EmptyAnswer");
const { removeDuplicateKeys } = require("./JsonRepair");
const { normalizeRegisteredAgentDelegations } = require("./RegisteredAgentDelegation");


function stripCodeFence(text) {

    const match =
        /^\s*```(?:json)?\s*([\s\S]*?)\s*```\s*$/i.exec(text);

    return match
        ? match[1]
        : text;
}


function parseToolArguments(raw) {

    const fenced =
        stripCodeFence(String(raw)).trim();

    /*
    | RT-4/R8, review #17: a loop-writer bloats the arguments with the same
    | JSON key many times. Duplicates alone never make JSON.parse fail (it
    | silently keeps the LAST copy), so the duplicate-key pass runs before
    | the first parse, not after it failed: the model's first value wins
    | every time, parsed or salvaged, and the result says it was repaired.
    */
    const deduplicated =
        removeDuplicateKeys(fenced);

    /* the deduplicated text first; the original if the pass broke it */
    const candidates =
        deduplicated !== null
            ? [{ text: deduplicated, repaired: true }, { text: fenced, repaired: false }]
            : [{ text: fenced, repaired: false }];

    for (const candidate of candidates) {

        let parsed;

        try {
            parsed = JSON.parse(candidate.text);
        } catch {
            continue;
        }

        /*
        | Arguments are always an object. An array or a bare value parses
        | cleanly and would then reach a tool as nonsense, so it is
        | refused here rather than deeper in.
        */

        if (
            parsed &&
            typeof parsed === "object" &&
            !Array.isArray(parsed)
        ) {

            return {
                arguments: parsed,
                repaired: candidate.repaired
            };
        }

        return { failed: "the arguments are not a JSON object" };
    }

    /* the salvage pass reads the first balanced object of the original */
    const text = fenced;

    const start = text.indexOf("{");

    if (start === -1) {

        return { failed: "there is no JSON object in the arguments" };
    }

    let depth = 0;
    let inString = false;
    let escaped = false;

    for (let index = start; index < text.length; index++) {

        const character = text[index];

        if (escaped) {

            escaped = false;

            continue;
        }

        if (character === "\\" && inString) {

            escaped = true;

            continue;
        }

        if (character === '"') {

            inString = !inString;

            continue;
        }

        if (inString) {
            continue;
        }

        if (character === "{") {

            depth++;

            continue;
        }

        if (character !== "}") {
            continue;
        }

        depth--;

        if (depth !== 0) {
            continue;
        }

        const balanced =
            text.slice(start, index + 1);

        /* the same first-value-wins rule as the parse above */
        const candidate =
            removeDuplicateKeys(balanced) ?? balanced;

        try {

            const parsed = JSON.parse(candidate);

            if (
                !parsed ||
                typeof parsed !== "object" ||
                Array.isArray(parsed)
            ) {
                return { failed: "the arguments are not a JSON object" };
            }

            return {
                arguments: parsed,

                repaired: true,

                ignored:
                    text.slice(index + 1).trim()
            };

        } catch {

            return { failed: "the arguments are not valid JSON" };
        }
    }

    return { failed: "the arguments are not valid JSON" };
}




function parseStructuredResponse(
    data
) {

    const message =
        data?.choices?.[0]?.message;

    if (!message) {

        throw new Error(
            "AI response does not contain a message."
        );
    }

    if (
        typeof message.content === "object" &&
        message.content !== null
    ) {

        return {
            message,

            structured:
                message.content,

            source:
                "structured_content"
        };
    }

    if (typeof message.content === "string") {

        const candidate =
            stripCodeFence(message.content).trim();

        if (candidate !== "") {

            try {

                return {
                    message,

                    structured:
                        JSON.parse(candidate),

                    source:
                        "structured_content"
                };

            } catch {

                /* plan P3: a comma before } or ] is the only change made */
                const lenient = shapes.lenientJson(candidate);

                if (lenient !== null) {
                    return { message, structured: lenient, source: "structured_content", shape_repairs: ["trailing_comma"] };
                }

                /* else fall through to the native protocol adapter */
            }
        }
    }

    const adapted =
        adaptNativeToolCalls(message);

    if (adapted) {

        return {
            message,

            structured:
                adapted,

            source:
                "native_tool_calls"
        };
    }

    const tagged = shapes.fromToolCallTags(message.content);

    if (tagged) {
        message.content = JSON.stringify(tagged.value);
        return { message, structured: tagged.value, source: "structured_content", shape_repairs: tagged.repairs };
    }

    /*
    | A sentence, a reasoning block or a fence around one action object
    | (roadmap P1-1): the object is recovered and the cleaned action
    | replaces the content, as the envelope repair below does.
    */

    const salvaged =
        salvageActionFromProse(message.content);

    if (salvaged) {

        ctx.events.emit("response:repaired", {
            repair: "prose_wrapper",
            tool: "action_envelope",
            dropped: [],
            ignored: `${salvaged.preamble} ${salvaged.trailing}`.trim().slice(0, 200)
        });

        ctx.logLine(
            null,
            "Recovered the action from an answer wrapped in prose."
        );

        message.content = JSON.stringify(salvaged.action);

        return {
            message,

            structured:
                salvaged.action,

            source:
                "structured_content",

            repaired:
                "prose_wrapper"
        };
    }

    /* plan P3: an answer in plain words, with no attempt at an action */
    const plain = shapes.plainTextFinal(message.content, data?.choices?.[0]?.finish_reason);

    if (plain) {
        message.content = JSON.stringify(plain.value);
        return { message, structured: plain.value, source: "structured_content", shape_repairs: plain.repairs };
    }

    throw emptyAnswerError(data);
}




function readModelAction(data) {

    let parsed;

    try {

        parsed = parseStructuredResponse(data);

    } catch (error) {

        /* A response capped mid-JSON is not an unexplained parser failure.
           The finish reason is authoritative and lets the correction prompt
           ask for a bounded write instead of repeating the same large action. */
        const truncated = truncatedResponseError(data);

        if (truncated) {
            throw truncated;
        }

        const rejectedResponse =
            responsePreview(data);

        if (isModelResponseError(error)) {

            error.details = {
                ...(error.details || {}),

                rejected_response:
                    error.details?.rejected_response ||
                    rejectedResponse
            };

            throw error;
        }

        throw modelResponseError(
            error.message,
            "UNREADABLE_RESPONSE",
            {
                rejected_response:
                    rejectedResponse
            }
        );
    }

    const shape = shapes.normalizeShape(parsed.structured);
    const shapeRepairs = [...(parsed.shape_repairs || []), ...shape.repairs];

    if (shapeRepairs.length > 0) {

        parsed.structured = shape.value;
        parsed.message.content = JSON.stringify(parsed.structured);

        ctx.events.emit("action:repaired", {
            repairs: shapeRepairs,
            action: parsed.structured && parsed.structured.action || null
        });

        ctx.logLine(null, `Read the answer in a common near-miss shape (${shapeRepairs.join(", ")}).`);
    }

    const envelopeRepair =
        repairStructuredAction(parsed.structured);

    if (envelopeRepair.repaired) {

        parsed.structured = envelopeRepair.action;

        /* The corrected action, not the malformed source string, belongs in
           the following tool conversation and any persisted session. */
        parsed.message.content =
            JSON.stringify(parsed.structured);

        const reportableRepair =
            envelopeRepair.moved_fields.length > 0 ||
            envelopeRepair.removed_items.length > 0 ||
            envelopeRepair.argument_repairs.length > 0;

        /* Defaulting fixed protocol metadata is normalisation, not an error.
           DeepSeek omits version routinely, so emitting a warning for every
           iteration only floods the event log with "repaired" noise. */
        if (reportableRepair) {

            ctx.events.emit("response:repaired", {
                repair: "action_envelope",
                tool: "action_envelope",
                dropped: [],
                source_field: envelopeRepair.source_field,
                moved_fields: envelopeRepair.moved_fields,
                defaulted_fields: envelopeRepair.defaulted_fields,
                removed_items: envelopeRepair.removed_items,
                argument_repairs: envelopeRepair.argument_repairs
            });

            const repairs = [
                envelopeRepair.moved_fields.length > 0
                    ? `moved ${envelopeRepair.moved_fields.join(", ")} out of ${envelopeRepair.source_field}`
                    : null,
                envelopeRepair.defaulted_fields.length > 0
                    ? `defaulted ${envelopeRepair.defaulted_fields.join(", ")}`
                    : null,
                envelopeRepair.removed_items.length > 0
                    ? `removed ${envelopeRepair.removed_items.join(", ")}`
                    : null,
                envelopeRepair.argument_repairs.length > 0
                    ? `cleaned Markdown links from ${
                        envelopeRepair.argument_repairs
                            .flatMap(item => item.fields.map(field => `${item.tool}.${field}`))
                            .join(", ")
                    }`
                    : null
            ].filter(Boolean);

            ctx.logLine(
                null,
                `Repaired the action envelope: ${repairs.join("; ")}.`
            );
        }
    }

    const delegationNormalization =
        normalizeRegisteredAgentDelegations(parsed.structured);

    if (delegationNormalization.repaired.length > 0) {
        parsed.structured = delegationNormalization.action;
        parsed.message.content = JSON.stringify(parsed.structured);

        for (const repair of delegationNormalization.repaired) {
            ctx.events.emit("response:repaired", repair);
            ctx.logLine(
                null,
                `Normalized registered-agent delegation to "${repair.agent}": ${repair.ignored.join(", ")}. The registered profile already defines persona, skills and tools.`
            );
        }
    }

    try {

        validateAction(parsed.structured);

    } catch (error) {

        throw modelResponseError(
            error.message,
            "INVALID_ACTION",
            {
                detected_action:
                    parsed.structured?.action ||
                    null,

                tool:
                    parsed.structured?.action === "tool_call" &&
                    Array.isArray(parsed.structured.tool_calls) &&
                    parsed.structured.tool_calls.length === 1
                        ? parsed.structured.tool_calls[0]?.name || null
                        : null,

                rejected_response:
                    responsePreview(data) ||
                    JSON.stringify(parsed.structured).slice(0, 2400)
            }
        );
    }

    return parsed;
}




module.exports = {
    stripCodeFence,
    parseToolArguments,
    parseStructuredResponse,
    readModelAction
};
