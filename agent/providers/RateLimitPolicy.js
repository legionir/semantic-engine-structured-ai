"use strict";

function describeEndpoint(url) {

    try {
        const parsed = new URL(String(url));
        return {
            endpoint: `${parsed.origin}${parsed.pathname}`,
            host: parsed.host,
            hostname: parsed.hostname
        };
    } catch {
        return {
            endpoint: "(invalid endpoint URL)",
            host: "unknown host",
            hostname: "unknown host"
        };
    }
}


function createRateLimitPolicy(deps, limiter) {

    function resolve(profile, role) {

        const target = describeEndpoint(profile.endpoint);
        const roleRpm = deps.settings.get(`ENDPOINT_${(role || "MAIN").toUpperCase()}_RPM`);

        if (Number(roleRpm) > 0) {
            return { rpm: Number(roleRpm), key: target.endpoint };
        }

        try {
            const overrides = JSON.parse(deps.settings.get("PROVIDER_RPM_OVERRIDES") || "{}");
            const rpm = Number(overrides[target.hostname]);

            if (rpm > 0) {
                return { rpm, key: `host:${target.hostname}` };
            }
        } catch {
            deps.logLine(null, "Ignoring invalid PROVIDER_RPM_OVERRIDES JSON.");
        }

        return {
            rpm: Number(deps.settings.get("PROVIDER_RPM")) || 0,
            key: target.endpoint
        };
    }


    async function respect(profile, role, agent, signal = null) {

        const limit = resolve(profile, role);

        if (limit.rpm <= 0) {
            return;
        }

        await limiter.acquire(
            limit.key,
            limit.rpm,
            waitMs => deps.events.emit("request:rate_wait", {
                agent,
                role: role || "MAIN",
                model: profile.model,
                wait_ms: waitMs
            }),
            { signal }
        );
    }


    function defer(profile, retryAfterMs, role) {

        const limit = resolve(profile, role);

        limiter.defer(
            limit.key,
            Number.isFinite(retryAfterMs) && retryAfterMs > 0 ? retryAfterMs : 15000
        );
    }


    return { respect, defer };
}


module.exports = { describeEndpoint, createRateLimitPolicy };
