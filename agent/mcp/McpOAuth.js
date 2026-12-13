"use strict";

/*
|--------------------------------------------------------------------------
| OAuth 2.1 for remote MCP servers (roadmap P4-08)
|--------------------------------------------------------------------------
|
| The MCP authorization specification, from the console:
|
|   1. discovery    the server's protected-resource metadata (RFC 9728:
|                   the WWW-Authenticate resource_metadata, else
|                   /.well-known/oauth-protected-resource), then its
|                   authorization server's metadata (RFC 8414, or OpenID
|                   discovery); a server without either gets the 2025-03-26
|                   defaults /authorize, /token, /register on its origin
|   2. registration dynamic client registration (RFC 7591) as a public
|                   client, unless the definition names a client_id
|   3. sign-in      authorization code with PKCE (S256) and state; the
|                   provider redirects to <console>/api/mcp/oauth/callback;
|                   the resource indicator (RFC 8707) names the server
|   4. tokens       kept in the secret store (encrypted, masked in every
|                   answer): the access token, the refresh token and a
|                   client secret if one was issued; the rest (client id,
|                   endpoints, expiry) in <data home>/mcp-oauth.json
|   5. refresh      an access token that expires within a minute, or that
|                   a 401 rejects, is refreshed without asking anyone; a
|                   refresh the provider refuses means signing in again
|
| providerFor(config) is what HttpTransport asks for a token.
|--------------------------------------------------------------------------
*/

const crypto = require("crypto");

const settings = require("../config");
const { httpTransport } = require("../providers/HttpTransport");
const BestEffort = require("../runtime/BestEffort");

const CLIENT_NAME = "structured-ai";
/* one OAuth round trip: MCP_OAUTH_TIMEOUT_MS, or MAX_REQUEST_MS when smaller */
const oauthTimeoutMs = () => {
    const own = settings.get("MCP_OAUTH_TIMEOUT_MS");
    const request = Number(settings.get("MAX_REQUEST_MS"));
    return request > 0 ? Math.min(own, request) : own;
};
const maxResponseBytes = () => settings.get("MCP_OAUTH_MAX_RESPONSE_BYTES");
const expiryMarginMs = () => settings.get("MCP_OAUTH_REFRESH_MARGIN_MS");
const flowTtlMs = () => settings.get("MCP_OAUTH_FLOW_TTL_MS");

const flows = new Map();
const flowGenerations = new Map();
const refreshing = new Map();


const storage = require("./McpOAuthStorage");
const { digest, readMetadata, metadataOf, saveMetadata, writeMetadata, readSecret, writeSecret } = storage;
const { effectiveProjectId } = require("../runtime/ProjectOverride");
const { normalizeEndpoint } = require("./transports/HttpTransport");
const bindingKey = (config, projectId = effectiveProjectId()) => storage.bindingKey(config, projectId, assertHttpUrl, normalizeEndpoint);


/* --------------------------------------------------------------- http */

function assertHttpUrl(rawUrl, label = "OAuth endpoint") {

    let parsed;

    try {
        parsed = new URL(String(rawUrl));
    } catch {
        throw Object.assign(new Error(`${label} is not a valid URL`), { status: 400 });
    }

    const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname);
    if ((parsed.protocol !== "https:" && !(parsed.protocol === "http:" && loopback)) ||
        parsed.username || parsed.password || parsed.hash) {
        throw Object.assign(new Error(`${label} must be HTTPS (HTTP on loopback only) and have no user info or fragment`), { status: 400 });
    }

    return parsed.href;
}


function parseBoundedJson(text, label = "OAuth response") {

    const raw = String(text || "");

    if (Buffer.byteLength(raw, "utf8") > maxResponseBytes()) {
        throw Object.assign(new Error(`${label} exceeded maximum allowed size`), { status: 502 });
    }

    return JSON.parse(raw);
}


async function getJson(url) {

    let safeUrl;

    try {
        safeUrl = assertHttpUrl(url, "OAuth metadata endpoint");
    } catch {
        return null;
    }

    let response;

    try {
        response = await httpTransport.request({
            url: safeUrl,
            method: "GET",
            headers: { accept: "application/json", "mcp-protocol-version": "2025-06-18" },
            maxResponseBytes: maxResponseBytes(),
            timeoutMs: oauthTimeoutMs()
        });
    } catch {
        return null;
    }

    try {
        const text = await response.text();
        if (response.status < 200 || response.status >= 300) return null;
        return parseBoundedJson(text, "OAuth metadata");
    } catch {
        return null;
    }
}


async function postForm(url, fields, { clientId, clientSecret, authMethod } = {}) {

    const safeUrl = assertHttpUrl(url, "token endpoint");
    const body = new URLSearchParams();
    const headers = { "content-type": "application/x-www-form-urlencoded", accept: "application/json" };

    for (const [key, value] of Object.entries(fields)) {
        if (value !== undefined && value !== null && value !== "") body.set(key, String(value));
    }

    if (clientSecret && authMethod === "client_secret_basic") {
        headers.authorization = `Basic ${Buffer.from(`${encodeURIComponent(clientId)}:${encodeURIComponent(clientSecret)}`).toString("base64")}`;
    } else {
        body.set("client_id", clientId);
        if (clientSecret) body.set("client_secret", clientSecret);
    }

    const response = await httpTransport.request({
        url: safeUrl,
        method: "POST",
        headers,
        body: body.toString(),
        maxResponseBytes: maxResponseBytes(),
        timeoutMs: oauthTimeoutMs()
    });
    const text = await response.text();
    let payload = null;

    try {
        payload = parseBoundedJson(text, "token response");
    } catch {
        payload = null;
    }

    if (response.status < 200 || response.status >= 300 || !payload || !payload.access_token) {
        const reason = payload && (payload.error_description || payload.error) ? `${payload.error}${payload.error_description ? `: ${payload.error_description}` : ""}` : `HTTP ${response.status}`;
        throw Object.assign(new Error(`the token endpoint refused the request (${reason})`), { status: 502, oauthError: payload && payload.error });
    }

    return payload;
}


/* -------------------------------------------------------------- discovery */

function resourceMetadataFrom(wwwAuthenticate) {

    const match = /resource_metadata="([^"]+)"/i.exec(String(wwwAuthenticate || ""));

    return match ? match[1] : null;
}


/* the server URL without fragment, as the resource indicator (RFC 8707) */
function canonicalResource(serverUrl) {

    const url = new URL(serverUrl);

    url.hash = "";

    return url.toString().replace(/\/$/, "");
}


async function discover(serverUrl, { wwwAuthenticate = null, authorizationServer = null } = {}) {

    const server = new URL(assertHttpUrl(serverUrl, "MCP resource"));
    const resource = canonicalResource(server.href);
    const candidates = [];
    const hinted = resourceMetadataFrom(wwwAuthenticate);
    if (hinted) {
        const url = new URL(assertHttpUrl(hinted, "resource metadata"));
        if (url.origin !== server.origin) throw new Error("resource metadata must share the MCP origin");
        candidates.push(url.href);
    }

    const pathPart = server.pathname.replace(/\/$/, "");
    if (pathPart) candidates.push(`${server.origin}/.well-known/oauth-protected-resource${pathPart}`);
    candidates.push(`${server.origin}/.well-known/oauth-protected-resource`);

    const issuerUrl = new URL(assertHttpUrl(authorizationServer || server.origin, "OAuth issuer"));
    if (issuerUrl.search) throw new Error("the OAuth issuer may not have a query string");
    const issuer = canonicalResource(issuerUrl.href);
    let resourceMetadata = null;
    for (const candidate of new Set(candidates)) {
        const entry = await getJson(candidate);
        if (!entry) continue;
        if (typeof entry.resource !== "string" || canonicalResource(assertHttpUrl(entry.resource)) !== resource) {
            throw new Error("OAuth metadata names a different MCP resource");
        }
        if (!Array.isArray(entry.authorization_servers) || !entry.authorization_servers.some(value =>
            typeof value === "string" && canonicalResource(assertHttpUrl(value, "advertised issuer")) === issuer)) {
            throw new Error("the MCP resource does not advertise the trusted issuer; configure oauth.authorization_server explicitly");
        }
        resourceMetadata = entry;
        break;
    }

    const issuerPath = issuerUrl.pathname.replace(/\/$/, "");
    const asCandidates = [
        `${issuerUrl.origin}/.well-known/oauth-authorization-server${issuerPath}`,
        ...(issuerPath ? [`${issuerUrl.origin}/.well-known/oauth-authorization-server`] : []),
        `${issuerUrl.origin}/.well-known/openid-configuration${issuerPath}`,
        ...(issuerPath ? [`${issuerUrl.origin}${issuerPath}/.well-known/openid-configuration`] : [])
    ];

    let metadata = null;

    for (const candidate of asCandidates) {
        metadata = await getJson(candidate);
        if (metadata) {
            if (typeof metadata.issuer !== "string" || canonicalResource(assertHttpUrl(metadata.issuer, "OAuth issuer")) !== issuer ||
                !metadata.authorization_endpoint || !metadata.token_endpoint) {
                throw new Error("OAuth discovery did not identify the configured issuer and its required endpoints");
            }
            break;
        }
        metadata = null;
    }

    if (!metadata) {
        if (authorizationServer) throw new Error("metadata for the configured OAuth issuer was unavailable");
        /* 2025-03-26: the defaults on the server's own origin */
        metadata = {
            issuer: issuerUrl.origin,
            authorization_endpoint: `${issuerUrl.origin}/authorize`,
            token_endpoint: `${issuerUrl.origin}/token`,
            registration_endpoint: `${issuerUrl.origin}/register`,
            fallback: true
        };
    }

    if (Array.isArray(metadata.code_challenge_methods_supported) && !metadata.code_challenge_methods_supported.includes("S256")) {
        throw Object.assign(new Error(`the authorization server ${metadata.issuer || issuer} does not support PKCE with S256, which OAuth 2.1 requires`), { status: 502 });
    }

    const endpoint = (value, label) => {
        const checked = new URL(assertHttpUrl(value, label));
        if (checked.origin !== issuerUrl.origin) {
            throw new Error(`${label} must use the approved issuer origin`);
        }
        return checked.href;
    };

    return {
        resource,
        scopes_supported: (resourceMetadata && resourceMetadata.scopes_supported) || metadata.scopes_supported || null,
        issuer,
        authorization_endpoint: endpoint(metadata.authorization_endpoint, "authorization_endpoint"),
        token_endpoint: endpoint(metadata.token_endpoint, "token_endpoint"),
        registration_endpoint: metadata.registration_endpoint ? endpoint(metadata.registration_endpoint, "registration_endpoint") : null
    };
}


async function register(endpoints, redirectUri, scopes) {

    if (!endpoints.registration_endpoint) {
        throw Object.assign(
            new Error("the authorization server offers no dynamic client registration; add oauth.client_id (and client_secret) to the server's definition"),
            { status: 400 }
        );
    }

    let response;

    try {
        response = await httpTransport.request({
            url: assertHttpUrl(endpoints.registration_endpoint, "registration endpoint"),
            method: "POST",
            headers: { "content-type": "application/json", accept: "application/json" },
            body: JSON.stringify({
                client_name: CLIENT_NAME,
                redirect_uris: [redirectUri],
                grant_types: ["authorization_code", "refresh_token"],
                response_types: ["code"],
                token_endpoint_auth_method: "none",
                ...(scopes && scopes.length ? { scope: scopes.join(" ") } : {})
            }),
            maxResponseBytes: maxResponseBytes(),
            timeoutMs: oauthTimeoutMs()
        });
    } catch (error) {
        throw Object.assign(new Error(`client registration failed: ${error.message}`), { status: 502 });
    }

    let payload = null;
    try {
        payload = parseBoundedJson(await response.text(), "registration response");
    } catch {
        payload = null;
    }

    if (response.status < 200 || response.status >= 300 || !payload || !payload.client_id) {
        throw Object.assign(
            new Error(`client registration was refused (${payload && (payload.error_description || payload.error) || `HTTP ${response.status}`})`),
            { status: 502 }
        );
    }

    return payload;
}


/* -------------------------------------------------------------- sign-in */

function base64url(buffer) {

    return buffer.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}


function pkce() {

    const verifier = base64url(crypto.randomBytes(32));
    const challenge = base64url(crypto.createHash("sha256").update(verifier).digest());

    return { verifier, challenge };
}


function redirectUriFor(requestBase) {

    const configured = String(settings.get("MCP_OAUTH_REDIRECT_BASE") || "").trim().replace(/\/$/, "");
    const base = configured || String(requestBase || "").replace(/\/$/, "");

    const checked = new URL(assertHttpUrl(base, "console callback base"));
    if (checked.search) throw new Error("the console callback base must not have a query string");
    return `${checked.href.replace(/\/$/, "")}/api/mcp/oauth/callback`;
}


function pruneFlows() {

    const now = Date.now();

    for (const [state, flow] of flows.entries()) {
        if (flow.expires_at < now) flows.delete(state);
    }
}


/*
| Starts a sign-in for a configured server: the authorization URL the
| console opens. config is the server's normalized definition.
*/
async function start(config, { requestBase, wwwAuthenticate = null, projectId } = {}) {

    projectId ??= effectiveProjectId() || null;
    const key = bindingKey(config, projectId);
    pruneFlows();

    const options = config.oauth;
    const redirectUri = redirectUriFor(requestBase);
    const resourceUrl = normalizeEndpoint(config.url).href;
    const endpoints = await discover(resourceUrl, { wwwAuthenticate, authorizationServer: options.authorization_server || null });
    const endpointBinding = digest(endpoints);
    const scopes = options.scopes || endpoints.scopes_supported || null;
    const saved = metadataOf(key) || {};
    let clientId = options.client_id || null;
    let clientSecret = options.client_secret || null;
    let authMethod = clientSecret ? "client_secret_post" : "none";

    if (!clientId) {
        if (saved.client_id && saved.redirect_uri === redirectUri && saved.endpoint_binding === endpointBinding) {
            clientId = saved.client_id;
            clientSecret = readSecret(key, "CLIENT_SECRET");
            authMethod = saved.auth_method;
        } else {
            const registered = await register(endpoints, redirectUri, scopes);
            clientId = registered.client_id;
            clientSecret = registered.client_secret || null;
            authMethod = registered.token_endpoint_auth_method || (clientSecret ? "client_secret_post" : "none");
        }
    }

    const { verifier, challenge } = pkce();
    const state = base64url(crypto.randomBytes(24));

    flows.set(state, {
        server: config.name,
        key,
        projectId,
        workspaceRoot: config.workspaceRoot,
        endpointBinding,
        issuer: endpoints.issuer,
        verifier,
        redirect_uri: redirectUri,
        client_id: clientId,
        client_secret: clientSecret,
        auth_method: authMethod,
        token_endpoint: endpoints.token_endpoint,
        resource: endpoints.resource,
        expires_at: Date.now() + flowTtlMs()
    });

    const url = new URL(endpoints.authorization_endpoint);

    url.searchParams.set("response_type", "code");
    url.searchParams.set("client_id", clientId);
    url.searchParams.set("redirect_uri", redirectUri);
    url.searchParams.set("code_challenge", challenge);
    url.searchParams.set("code_challenge_method", "S256");
    url.searchParams.set("state", state);
    url.searchParams.set("resource", endpoints.resource);

    if (scopes && scopes.length) url.searchParams.set("scope", scopes.join(" "));

    return { server: config.name, authorization_url: url.toString(), redirect_uri: redirectUri, state, expires_in: Math.round(flowTtlMs() / 1000) };
}


function storeTokens(server, payload, { fresh = false, metadata = {} } = {}) {

    writeSecret(server, "ACCESS", payload.access_token);

    if (payload.refresh_token || fresh) writeSecret(server, "REFRESH", payload.refresh_token);

    return saveMetadata(server, {
        ...metadata,
        expires_at: Number(payload.expires_in) > 0 ? Date.now() + Number(payload.expires_in) * 1000 : null,
        scope: payload.scope || null,
        token_type: payload.token_type || "Bearer",
        signed_in_at: Date.now(),
        refreshed_at: Date.now()
    });
}


/* the provider's redirect: the code for tokens, once, for a known state */
async function complete({ state, code, error, error_description: description, iss } = {}, { resolveConfig } = {}) {

    pruneFlows();

    const flow = state ? flows.get(state) : null;

    if (!flow) {
        throw Object.assign(new Error("this sign-in is unknown or has expired; start it again from the console"), { status: 400 });
    }

    flows.delete(state);
    const generation = flowGenerations.get(flow.key);

    if (error) {
        throw Object.assign(new Error(`the provider refused the sign-in: ${error}${description ? ` (${description})` : ""}`), { status: 400, server: flow.server });
    }

    if (iss && canonicalResource(assertHttpUrl(iss, "OAuth callback issuer")) !== flow.issuer) {
        throw Object.assign(new Error("the callback issuer does not match the sign-in"), { status: 400 });
    }
    if (!code) {
        throw Object.assign(new Error("the provider sent no authorization code"), { status: 400, server: flow.server });
    }

    const checkCurrent = () => {
        if (flowGenerations.get(flow.key) !== generation || typeof resolveConfig !== "function" || bindingKey(resolveConfig(flow), flow.projectId) !== flow.key) {
            throw Object.assign(new Error("the server configuration changed; start sign-in again"), { status: 409 });
        }
    };
    checkCurrent();
    const payload = await postForm(flow.token_endpoint, {
        grant_type: "authorization_code",
        code,
        redirect_uri: flow.redirect_uri,
        code_verifier: flow.verifier,
        resource: flow.resource
    }, { clientId: flow.client_id, clientSecret: flow.client_secret, authMethod: flow.auth_method });

    checkCurrent();
    flowGenerations.set(flow.key, Symbol());
    writeSecret(flow.key, "CLIENT_SECRET", flow.client_secret);
    storeTokens(flow.key, payload, { fresh: true, metadata: {
        issuer: flow.issuer, token_endpoint: flow.token_endpoint, resource: flow.resource,
        redirect_uri: flow.redirect_uri, client_id: flow.client_id, auth_method: flow.auth_method,
        endpoint_binding: flow.endpointBinding, grant: base64url(crypto.randomBytes(18))
    } });

    emitEvent("mcp:oauth", { server: flow.server, status: "signed_in" });

    return { server: flow.server, signed_in: true };
}


/* ------------------------------------------------------------- refresh */

function loginRequired(server) {

    return Object.assign(new Error(`MCP server "${server}" needs a sign-in from the console`), { code: "MCP_OAUTH_REQUIRED" });
}


async function refresh(config, projectId) {

    const server = config.name;
    const key = bindingKey(config, projectId);
    if (refreshing.has(key)) return refreshing.get(key);
    const work = (async () => {
        const saved = metadataOf(key);
        const refreshToken = readSecret(key, "REFRESH");
        if (!refreshToken || !saved?.grant || !saved.token_endpoint || !saved.issuer ||
            new URL(assertHttpUrl(saved.token_endpoint)).origin !== new URL(assertHttpUrl(saved.issuer)).origin) {
            throw loginRequired(server);
        }
        try {
            const payload = await postForm(saved.token_endpoint, {
                grant_type: "refresh_token", refresh_token: refreshToken, resource: saved.resource
            }, {
                clientId: saved.client_id, clientSecret: readSecret(key, "CLIENT_SECRET"), authMethod: saved.auth_method
            });
            if (metadataOf(key)?.grant !== saved.grant) throw loginRequired(server);
            storeTokens(key, payload);
            emitEvent("mcp:oauth", { server, status: "refreshed" });
            return payload.access_token;
        } catch (error) {
            if (error.oauthError === "invalid_grant" && metadataOf(key)?.grant === saved.grant) {
                signOut(config, { projectId });
                emitEvent("mcp:oauth", { server, status: "expired" });
            }
            throw loginRequired(server);
        }
    })();
    refreshing.set(key, work);
    try {
        return await work;
    } finally {
        refreshing.delete(key);
    }
}


function providerFor(config) {

    return {
        async accessToken() {
            const key = bindingKey(config);
            const saved = metadataOf(key);
            const token = saved?.grant && readSecret(key, "ACCESS");
            const now = Date.now();
            if (token && (!saved.expires_at || saved.expires_at - expiryMarginMs() > now)) return token;
            if (saved?.grant && readSecret(key, "REFRESH")) return refresh(config);
            if (token && saved.expires_at > now) return token;
            throw loginRequired(config.name);
        },
        afterUnauthorized() {
            return refresh(config);
        }
    };
}


function status(config, projectId) {

    let key;
    try {
        key = bindingKey(config, projectId);
    } catch {
        return { server: config?.name, signed_in: false, refreshable: false };
    }
    const saved = metadataOf(key) || {};
    const access = Boolean(saved.grant && readSecret(key, "ACCESS"));
    const refreshable = Boolean(saved.grant && readSecret(key, "REFRESH"));
    return {
        server: config.name, signed_in: access || refreshable,
        expires_at: access ? saved.expires_at || null : null,
        expired: Boolean(access && saved.expires_at && saved.expires_at < Date.now()),
        refreshable, scope: saved.scope || null, issuer: saved.issuer || null,
        client_id: saved.client_id || null, signed_in_at: saved.signed_in_at || null,
        refreshed_at: saved.refreshed_at || null
    };
}


function signOut(config, { forgetClient = false, projectId } = {}) {

    const key = bindingKey(config, projectId);
    flowGenerations.set(key, Symbol());
    for (const [state, flow] of flows) if (flow.key === key) flows.delete(state);
    const all = readMetadata();
    if (all[key]) {
        if (forgetClient) delete all[key];
        else for (const field of ["grant", "expires_at", "scope", "signed_in_at", "refreshed_at", "token_type"]) delete all[key][field];
        writeMetadata(all);
    }
    writeSecret(key, "ACCESS", null);
    writeSecret(key, "REFRESH", null);
    if (forgetClient) writeSecret(key, "CLIENT_SECRET", null);
    emitEvent("mcp:oauth", { server: config.name, status: "signed_out" });
    return status(config, projectId);
}


function emitEvent(type, payload) {

    /* best-effort */
    BestEffort.emit(type, payload);
}


module.exports = {
    discover,
    register,
    start,
    complete,
    refresh,
    providerFor,
    status,
    signOut
};
