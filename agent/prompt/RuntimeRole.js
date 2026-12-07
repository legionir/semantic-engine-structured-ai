"use strict";

/*
| Runtime messages (RT-12, R30)
|
| run_status, runtime_notice and sub_agent_results are injected by the
| runtime, not typed by the user. On the wire they go out as system
| messages, so the model never mistakes them for a user request and the
| trust boundary between the two stays visible in every request.
*/

/*
| Only the runtime decides what is a runtime message: it sets
| `runtime: true` where it creates the message (RunState, AgentRun,
| ActionCorrection, RunGoal, ActionProcessor, PromptBuilder). The content is
| never trusted: a user who types {"type":"runtime_notice"} stays a user.
| The flag is a plain property, so it survives the session JSON round trip.
*/
function isRuntimeMessage(message) {

    return Boolean(message && message.role === "user" && message.runtime === true);
}


/* hides the flag from JSON bodies while adapters can still read it */
function markRuntime(target, runtime) {

    if (runtime === true) {
        Object.defineProperty(target, "runtime", { value: true, enumerable: false, configurable: true, writable: true });
    }

    return target;
}


/* the wire form of a history message: role remapped, runtime flag kept non-enumerable */
function wireMessage(message) {

    const { runtime, ...rest } = message || {};

    return markRuntime({ ...rest, role: wireRole(message) }, runtime);
}


function wireRole(message) {

    return isRuntimeMessage(message) ? "system" : (message.role || "user");
}


module.exports = {
    wireRole,
    wireMessage
};
