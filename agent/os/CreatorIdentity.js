"use strict";

const { createHash, KeyObject, verify } = require("node:crypto");
const { ContractError } = require("./Contracts");

const HEADER = Buffer.from('{"alg":"EdDSA","typ":"agent-os-creator+jwt"}').toString("base64url");
const MAX_TTL = 120;
const segment = /^[A-Za-z0-9_-]+(?![\s\S])/;
const label = (value, max) => typeof value === "string" && value.length > 0 && value.length <= max && !/[^A-Za-z0-9_.:-]/.test(value);
const sha256 = input => createHash("sha256").update(input).digest("hex");
const denied = () => new ContractError("OS_CREATOR_AUTH", "A current verified creator identity is required.");

const identities = new WeakSet();
const realmFor = (issuer, audience) => sha256(JSON.stringify([issuer, audience]));
const ownerFor = (issuer, audience, subject) => sha256(JSON.stringify([issuer, audience, subject]));
const validRealm = (issuer, audience) => label(issuer, 128) && label(audience, 128) && audience.startsWith("agent-os-creators:");

function identityBoundary(issuer, audience, authenticate, assignmentKey) {
    const identity = Object.freeze({ realm: realmFor(issuer, audience), authenticate, assignmentKey,
        checkOwner(context, owner) { if (authenticate(context) !== owner) throw denied(); } });
    identities.add(identity);
    return identity;
}

// The adapter is private composition only. A verified transport must resolve
// the opaque context itself. Request bodies cannot declare a creator subject.
function trustedCreatorSession({ issuer, audience, resolve, now = Date.now }) {
    if (!validRealm(issuer, audience) || typeof resolve !== "function" || typeof now !== "function") {
        throw new TypeError("Configure a dedicated creator session verifier and workspace namespace.");
    }
    return identityBoundary(issuer, audience, context => {
        if (context === null || typeof context !== "object" || Array.isArray(context)) throw denied();
        const verified = resolve(context);
        const current = now();
        if (!verified || !label(verified.subject, 128) || !Number.isSafeInteger(current) || current < 0 ||
            !Number.isSafeInteger(verified.expiresAtMs) || verified.expiresAtMs <= current) throw denied();
        return ownerFor(issuer, audience, verified.subject);
    });
}

function creatorIdentity(identity, issuerConfig) {
    if (identity === undefined) return trustedCreatorIssuer(issuerConfig);
    if (!identities.has(identity) || Object.keys(issuerConfig).length) throw new TypeError("Use one trusted creator verification boundary.");
    return identity;
}

// The deployment, not this module or the Console, enrolls the creator and
// supplies the isolated issuer's public key. No endpoint accepts assertions yet.
function trustedCreatorIssuer({ issuer, audience, publicKey, now = Date.now }) {
    if (!validRealm(issuer, audience) ||
        !(publicKey instanceof KeyObject) || publicKey.type !== "public" || publicKey.asymmetricKeyType !== "ed25519" || typeof now !== "function") {
        throw new TypeError("Configure a dedicated creator issuer, workspace audience and Ed25519 public key.");
    }
    return identityBoundary(issuer, audience, assertion => {
        if (typeof assertion !== "string" || assertion.length > 2048) throw denied();
        const [header, body, signed, ...rest] = assertion.split(".");
        if (header !== HEADER || !body || !signed || rest.length || !segment.test(body) || !segment.test(signed)) throw denied();
        const signature = Buffer.from(signed, "base64url");
        if (signature.length !== 64 || signature.toString("base64url") !== signed ||
            !verify(null, Buffer.from(`${header}.${body}`), publicKey, signature)) throw denied();
        const bytes = Buffer.from(body, "base64url");
        if (bytes.toString("base64url") !== body) throw denied();
        let claims;
        try { claims = JSON.parse(bytes.toString("utf8")); }
        catch (error) { if (error instanceof SyntaxError) throw denied(); throw error; }
        if (!claims || Object.keys(claims).length !== 5 || claims.iss !== issuer || claims.aud !== audience ||
            !label(claims.sub, 128) || !Number.isSafeInteger(claims.iat) || !Number.isSafeInteger(claims.exp) ||
            !Buffer.from(JSON.stringify(claims)).equals(bytes)) throw denied();
        const current = Math.floor(now() / 1000);
        if (!Number.isSafeInteger(current) || claims.iat < 0 || claims.iat > current || claims.exp <= current ||
            claims.exp - claims.iat > MAX_TTL) throw denied();
        return ownerFor(issuer, audience, claims.sub);
    }, publicKey);
}

module.exports = { trustedCreatorIssuer, trustedCreatorSession, creatorIdentity };
