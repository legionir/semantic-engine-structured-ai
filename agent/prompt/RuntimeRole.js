"use strict";

/*
| Runtime messages (RT-12, R30)
|
| run_status, runtime_notice and sub_agent_results are injected by the
| runtime, not typed by the user. On the wire they go out as system
| messages, so the model never mistakes them for a user request and the
| trust boundary between the two stays visible in every request.
*/

const RUNTIME_TYPES = new Set([
    "run_status",
    "runtime_notice",
    "sub_agent_results"
]);


function isRuntimeMessage(message) {

    if (!message || message.role !== "user") {
        return false;
    }

    if (message.runtime === true) {
        return true;
    }

    const content =
        typeof message.content === "string"
            ? message.content
            : null;

    if (!content || !content.startsWith("{")) {
        return false;
    }

    try {

        const parsed = JSON.parse(content);

        return RUNTIME_TYPES.has(parsed && parsed.type);

    } catch {

        return false;
    }
}


function wireRole(message) {

    return isRuntimeMessage(message) ? "system" : (message.role || "user");
}


module.exports = {
    wireRole
};
