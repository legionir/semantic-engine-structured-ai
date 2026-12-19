"use strict";

/* 
| A routed request (several providers, roles or fallbacks) with the
| per-role endpoint settings (ENDPOINT_<ROLE>_*) the resolved profile
| carries applied to the provider it shares with the primary. Retries are
| the executor's, so each spec gets maxRetries 0.
|
| Plan phase 2: roles are also built from the layers. An
| ENDPOINT_<ROLE>_MODEL that names a PROVIDERS entry ("p3/qwen-2.5")
| routes that layer to that provider, winning over PROVIDER_ROLES with a
| warning, and ENDPOINT_<ROLE>_FALLBACKS gives the layer its own
| fallback chain (429/5xx moves on; the router never retries an abort or
| a stream that already emitted).
*/

const { fromSettings, inherit } = require("./ProviderConfig");
const { providerNames } = require("./ProviderRegistry");
const ProviderCatalog = require("./ProviderCatalog");
const { ROLES } = require("./EndpointProfiles");
const { hasPrimaryEndpoint } = require("./ProviderResolution");
const { logs } = require("../runtime/LogStore");

const warnedLayers = new Set();


/* does this request need the router? (a second provider, roles, fallbacks) */
function hasMultiProviderConfig(settings) {

    const provider = settings.get("AGENT_PROVIDER");

    if (provider && provider !== "openai-compatible" && providerNames().includes(provider)) {
        return true;
    }

    const realStore = typeof settings.definitionOf === "function";
    const roles = settings.get("PROVIDER_ROLES");

    if (roles && String(roles).trim() !== "" && (realStore || String(roles).trim().startsWith("{"))) {
        return true;
    }

    const fallbacks = settings.get("PROVIDER_FALLBACKS");

    if (fallbacks && String(fallbacks).trim() !== "" && (realStore || String(fallbacks).trim().startsWith("["))) {
        return true;
    }

    /* named providers and per-layer fallback chains route through the router too */
    const providers = settings.get("PROVIDERS");

    if (providers && String(providers).trim() !== "" && (realStore || String(providers).trim().startsWith("["))) {
        return true;
    }

    for (const role of ROLES) {
        const layerFallbacks = settings.get(`ENDPOINT_${role}_FALLBACKS`);
        if (layerFallbacks && String(layerFallbacks).trim() !== "" && (realStore || String(layerFallbacks).trim().startsWith("["))) {
            return true;
        }
    }

    return false;
}


const warnedBroken = new Set();


function warnBrokenLayer(role, error) {

    const key = `${role}|${error.message}`;

    if (warnedBroken.has(key)) return;

    warnedBroken.add(key);
    logs.warn("ai", `ENDPOINT_${role}_MODEL cannot be routed: ${error.message}`);
}


function warnLayerOverride(role) {

    if (warnedLayers.has(role)) return;

    warnedLayers.add(role);
    logs.warn(
        "ai",
        `ENDPOINT_${role}_MODEL overrides PROVIDER_ROLES["${role}"]; the layer wins.`
    );
}


function applyRoleProfileOverrides(settings, spec, profile, primaryProvider) {
    const out = { ...spec, maxRetries: 0 };
    const roleName = profile.role || "MAIN";
    const hasRoleBase = Boolean(settings.get(`ENDPOINT_${roleName}_BASE_URL`));
    const hasRoleKey = Boolean(settings.get(`ENDPOINT_${roleName}_API_KEY`));
    const hasRoleModel = Boolean(settings.get(`ENDPOINT_${roleName}_MODEL`));
    const hasRoleTemp = Number(settings.get(`ENDPOINT_${roleName}_TEMPERATURE`)) >= 0;
    /* a spec built from a PROVIDERS entry carries its own endpoint and
       key: the selected provider wins, a stale layer endpoint cannot
       redirect it (the operator's model decides where the request goes) */
    const fromProvider = Boolean(spec.fromProvider);

    if (out.provider === primaryProvider) {
        if (hasRoleBase && !fromProvider) out.baseUrl = profile.base_url;
        if (hasRoleKey && !fromProvider) out.apiKey = profile.api_key;
        if (hasRoleModel && !spec.origin) out.model = profile.model;
        if (out.origin === "primary" || out.origin === "role") {
            if (hasRoleModel) out.model = profile.model;
            if (hasRoleTemp) out.temperature = profile.temperature;
        }
    }
    if (Array.isArray(out.fallbacks)) {
        out.fallbacks = out.fallbacks.map(fb => {
            const rest = { ...fb };
            delete rest.fromProvider;
            return { ...rest, maxRetries: 0 };
        });
    }
    delete out.fromProvider;
    return out;
}


/* The layer specs: one per role with its own model. A PROVIDERS ref
   ("p3/qwen") routes the layer to that provider; a plain model runs on
   the layer's own endpoint (its base or the primary). Either way the
   layer's spec is built so it wins over PROVIDER_ROLES — a plain layer
   model used to be dropped whenever the role config named another
   provider, silently sending the layer's request somewhere else. */
function layerRoles(settings, baseConfig, entries, requestRole = null, explicitPick = false) {

    const out = {};

    for (const role of ROLES) {

        let ref;

        try {
            ref = ProviderCatalog.resolveRef(settings.get(`ENDPOINT_${role}_MODEL`), entries, {
                primaryEndpoint: hasPrimaryEndpoint(settings, role)
            });
        } catch (error) {
            /* a broken ref fails its own role's requests (the executor
               refuses them first), never another role's */
            if ((!requestRole || role === requestRole) && !explicitPick) {
                error.message = `ENDPOINT_${role}_MODEL: ${error.message}`;
                throw error;
            }
            warnBrokenLayer(role, error);
            continue;
        }

        if (!ref) continue;

        const temperature = Number(settings.get(`ENDPOINT_${role}_TEMPERATURE`));
        let raw;

        if (!ref.providerId) {
            raw = { model: ref.model };
        } else {
            const entry = ProviderCatalog.findEntry(entries, ref.providerId);
            raw = ProviderCatalog.rawSpecFor(
                entry,
                ref.model,
                settings,
                temperature >= 0 ? temperature : baseConfig.primary.temperature
            );
        }

        out[role] = inherit(raw, baseConfig.primary, "role");
    }

    return out;
}


/* ENDPOINT_<ROLE>_FALLBACKS: refs and legacy specs, against the role's main spec */
function roleFallbacks(settings, role, entries, main) {

    const list = ProviderCatalog.parseRoleFallbacks(role, settings.get(`ENDPOINT_${role}_FALLBACKS`));

    return list.map(item => {

        if (typeof item === "string") {

            const text = item.trim();
            const slash = text.indexOf("/");

            if (slash > 0) {

                const prefix = text.slice(0, slash);
                const model = text.slice(slash + 1);

                const entry = ProviderCatalog.findEntry(entries, prefix);

                if (entry) {
                    return inherit(ProviderCatalog.rawSpecFor(entry, model, settings), main, "fallback");
                }

                /* resolveRef wording: "default/" and an unknown id are
                   errors; only an empty catalog with an explicit primary
                   endpoint keeps a slashed name whole */
                ProviderCatalog.resolveRef(text, entries, { primaryEndpoint: hasPrimaryEndpoint(settings, role) });
            }
        }

        return inherit(item, main, "fallback");
    });
}


/* the router's config for one request: retries stay with the executor */
function routedConfig(settings, profile) {
    const baseConfig = fromSettings(settings);
    const primaryProvider = baseConfig.primary.provider;
    const apply = spec => applyRoleProfileOverrides(settings, spec, profile, primaryProvider);
    const entries = ProviderCatalog.parse(settings.get("PROVIDERS"));
    const roles = {};

    for (const [k, v] of Object.entries(baseConfig.roles || {})) {
        roles[k] = apply(v);
    }

    /* layers win over PROVIDER_ROLES (item 20), with a warning */
    for (const [role, spec] of Object.entries(layerRoles(
        settings, baseConfig, entries, profile && (profile.role || "MAIN"),
        /* the chat or console named its own model: a broken saved layer
           value for this role is overridden anyway, so it only warns */
        Boolean(profile && profile.model && ["console", "agent"].includes(profile.model_source))
    ))) {
        if (roles[role]) warnLayerOverride(role);
        roles[role] = apply(spec);
    }

    /* item 32/31: a console pick or the agent's own model outranks
       whatever role spec the layer built, and a Provider/Model reference
       routes the role to that provider. A profile without a model of its
       own does NOT rewrite a role PROVIDER_ROLES already configured —
       an unconfigured layer outranks nothing the role was given of its
       own. Runs before the fallback loop so the layer's fallback
       chain still attaches on top; a layer-sourced profile is skipped —
       layerRoles already built that spec. */
    const role = profile && (profile.role || "MAIN");
    /* "inherited:MAIN" (an empty layer running on MAIN's model) builds
       its role from MAIN's provider ref the same way — unless
       PROVIDER_ROLES configured that role explicitly: explicit beats
       inherited */
    const hasWinner = profile && profile.model && profile.model_source !== "layer" &&
        (profile.provider_id || profile.model_source === "console" || profile.model_source === "agent") &&
        !(profile.model_source === "inherited:MAIN" && roles[role]);
    if (hasWinner) {
        const roleTemp = Number(settings.get(`ENDPOINT_${role}_TEMPERATURE`));
        const chosenTemp = roleTemp >= 0
            ? roleTemp
            : (Number(profile.temperature) >= 0 ? Number(profile.temperature) : baseConfig.primary.temperature);
        if (profile.provider_id) {
            const entry = ProviderCatalog.findEntry(entries, profile.provider_id);
            if (entry) {
                const raw = ProviderCatalog.rawSpecFor(entry, profile.model, settings, chosenTemp);
                roles[role] = apply(inherit(raw, baseConfig.primary, "role"));
            }
        } else {
            roles[role] = apply({
                ...baseConfig.primary,
                model: profile.model,
                temperature: chosenTemp,
                origin: "primary"
            });
        }
    }

    /* the layer's own fallback chain (item 19) */
    for (const role of ROLES) {

        const extra = roleFallbacks(settings, role, entries, roles[role] || baseConfig.primary);

        if (!extra.length) continue;

        const main = roles[role] || apply({ ...baseConfig.primary });

        roles[role] = apply({
            ...main,
            fallbacks: [...extra, ...(Array.isArray(main.fallbacks) ? main.fallbacks : [])]
        });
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


/* One explicitly named target. Do not append legacy fallbacks, inherit
   credentials from the primary endpoint, or read unrelated role configs. */
function chainCandidateConfig(settings, profile) {
    const entry = ProviderCatalog.findEntry(ProviderCatalog.parse(settings.get("PROVIDERS")), profile.provider_id);
    if (!ProviderCatalog.isEnabled(entry)) {
        throw new Error(`The model chain provider for ${profile.role} is no longer available.`);
    }
    const raw = ProviderCatalog.rawSpecFor(entry, profile.model, settings, profile.temperature);
    const { fromProvider, ...spec } = raw;
    return {
        primary: {
            ...spec,
            origin: "chain",
            maxRetries: 0,
            promptCaching: settings.get("PROMPT_CACHING"),
            contextTokens: settings.get(`ENDPOINT_${profile.role}_CONTEXT_TOKENS`) || settings.get("CONTEXT_WINDOW_TOKENS") || 0
        },
        roles: {},
        fallbacks: [],
        retry: { maxRetries: 0 }
    };
}

module.exports = { applyRoleProfileOverrides, routedConfig, chainCandidateConfig, hasMultiProviderConfig };
