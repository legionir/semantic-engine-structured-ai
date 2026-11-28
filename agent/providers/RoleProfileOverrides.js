"use strict";

/*
| A routed request (several providers, roles or fallbacks) with the
| per-role endpoint settings (ENDPOINT_<ROLE>_*) the resolved profile
| carries applied to the provider it shares with the primary. Retries are
| the executor's, so each spec gets maxRetries 0.
*/

const { fromSettings, inherit } = require("./ProviderConfig");


function applyRoleProfileOverrides(settings, spec, profile, primaryProvider) {
    const out = { ...spec, maxRetries: 0 };
    const roleName = profile.role || "MAIN";
    const hasRoleBase = Boolean(settings.get(`ENDPOINT_${roleName}_BASE_URL`));
    const hasRoleKey = Boolean(settings.get(`ENDPOINT_${roleName}_API_KEY`));
    const hasRoleModel = Boolean(settings.get(`ENDPOINT_${roleName}_MODEL`));
    const hasRoleTemp = Number(settings.get(`ENDPOINT_${roleName}_TEMPERATURE`)) >= 0;

    if (out.provider === primaryProvider) {
        if (hasRoleBase) out.baseUrl = profile.base_url;
        if (hasRoleKey) out.apiKey = profile.api_key;
        if (hasRoleModel && !spec.origin) out.model = profile.model;
        if (out.origin === "primary" || out.origin === "role") {
            if (hasRoleModel) out.model = profile.model;
            if (hasRoleTemp) out.temperature = profile.temperature;
        }
    }
    if (Array.isArray(out.fallbacks)) {
        out.fallbacks = out.fallbacks.map(fb => ({ ...fb, maxRetries: 0 }));
    }
    return out;
}


/* the router's config for one request: retries stay with the executor */
function routedConfig(settings, profile) {
    const baseConfig = fromSettings(settings);
    const primaryProvider = baseConfig.primary.provider;
    const apply = spec => applyRoleProfileOverrides(settings, spec, profile, primaryProvider);
    const roles = {};
    for (const [k, v] of Object.entries(baseConfig.roles || {})) {
        roles[k] = apply(v);
    }
    return {
        ...baseConfig,
        primary: apply(baseConfig.primary),
        roles,
        fallbacks: (baseConfig.fallbacks || []).map(fb =>
            apply(fb.origin ? fb : inherit(fb, baseConfig.primary, "fallback"))
        ),
        retry: { ...baseConfig.retry, maxRetries: 0 }
    };
}


module.exports = { applyRoleProfileOverrides, routedConfig };
