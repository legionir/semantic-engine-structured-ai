"use strict";

const { createHash, KeyObject, verify } = require("node:crypto");
const { ContractError } = require("./Contracts");

const HEADER = Buffer.from('{"alg":"EdDSA","typ":"agent-os-creator+jwt"}').toString("base64url");
const MAX_TTL = 120;
const segment = /^[A-Za-z0-9_-]+(?![\s\S])/;
const label = (value, max) => typeof value === "string" && value.length > 0 && value.length <= max && !/[^A-Za-z0-9_.:-]/.test(value);
const sha256 = input => createHash("sha256").update(input).digest("hex");
const denied = () => new ContractError("OS_CREATOR_AUTH", "A current verified creator identity is required.");

// The deployment, not this module or the Console, enrolls the creator and
// supplies the isolated issuer's public key. No endpoint accepts assertions yet.
function trustedCreatorIssuer({ issuer, audience, publicKey, now = Date.now }) {
    if (!label(issuer, 128) || !label(audience, 128) || !audience.startsWith("agent-os-creators:") ||
        !(publicKey instanceof KeyObject) || publicKey.type !== "public" || publicKey.asymmetricKeyType !== "ed25519" || typeof now !== "function") {
        throw new TypeError("Configure a dedicated creator issuer, workspace audience and Ed25519 public key.");
    }
    return {
        realm: sha256(JSON.stringify([issuer, audience])),
        authenticate(assertion) {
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
            return sha256(JSON.stringify([issuer, audience, claims.sub]));
        }
    };
}

module.exports = { trustedCreatorIssuer };
