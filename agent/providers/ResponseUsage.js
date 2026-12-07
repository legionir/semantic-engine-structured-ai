"use strict";

/*
| The tokens of one model response, kept beside the response object the
| request executor returns (a WeakMap: nothing is added to the provider's
| data and nothing outlives it). The response reporter reads it, so the
| agent:response event, and the conversation message drawn from it,
| carry what that response used.
*/

const notes = new WeakMap();


function remember(data, usage) {

    if (data && typeof data === "object" && usage && typeof usage === "object") {
        notes.set(data, usage);
    }

    return usage || null;
}


function usageOf(data) {

    return data && typeof data === "object" ? notes.get(data) || null : null;
}


/* What an answered request used (the provider's numbers or an estimate),
   charged to its run by deps.recordUsage and kept beside the response.
   The provider is the one that answered (routing) or the primary. */
function record(deps, data, { profile, agent, role, request }) {

    if (typeof deps.recordUsage !== "function" || !data || typeof data !== "object") return null;

    const provider = data.routing && data.routing.provider ? data.routing.provider : undefined;

    return remember(data, deps.recordUsage({
        model: data.model || profile.model,
        provider,
        usage: data.usage,
        agent,
        role,
        request,
        response: data
    }));
}


/* request:end's token fields; none when the request was not answered */
function endFields(usage, model) {

    return usage ? {
        model: usage.model || model,
        ...(usage.provider ? { provider: usage.provider } : {}),
        prompt_tokens: usage.prompt_tokens,
        completion_tokens: usage.completion_tokens,
        cached_tokens: usage.cached_tokens,
        ...(usage.reasoning_tokens > 0 ? { reasoning_tokens: usage.reasoning_tokens } : {}),
        estimated: usage.estimated === true,
        ...(usage.sections && typeof usage.sections === "object" ? { sections: usage.sections } : {})
    } : {};
}


module.exports = { remember, usageOf, record, endFields };
