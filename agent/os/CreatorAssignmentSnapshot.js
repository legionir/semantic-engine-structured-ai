"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { createHash, KeyObject, verify } = require("node:crypto");
const { ContractError } = require("./Contracts");

const FILE = "installed-creator-assignments.json";
const MAX_BYTES = 384 * 1024;
const MAX_FIXTURE_LIFETIME = 24 * 60 * 60 * 1000;
const DOMAIN = Buffer.from("agent-os-installed-creator-assignments-v2\0", "utf8");
const hex = /^[a-f0-9]{64}$/;
const segment = /^[A-Za-z0-9_-]+(?![\s\S])/;
const hash = value => createHash("sha256").update(value).digest("hex");
const exact = (value, keys) => value && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const publicEd25519 = key => key instanceof KeyObject && key.type === "public" && key.asymmetricKeyType === "ed25519";
const fingerprint = key => hash(key.export({ type: "spki", format: "der" }));
const unusable = () => new ContractError("OS_CREATOR_ASSIGNMENT_UNAVAILABLE", "The private assignment snapshot is unavailable.");

function directoryStamp(root) {
    const info = fs.lstatSync(root, { bigint: true });
    if (!info.isDirectory() || info.uid !== BigInt(process.getuid()) || (info.mode & 0o077n) !== 0n || info.birthtimeNs <= 0n ||
        fs.realpathSync(root) !== root) throw unusable();
    return hash(JSON.stringify([root, String(info.dev), String(info.ino), String(info.birthtimeNs)]));
}

function bytesAt(root, stamp) {
    if (directoryStamp(root) !== stamp) throw unusable();
    const file = path.join(root, FILE);
    const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    try {
        const info = fs.fstatSync(fd, { bigint: true });
        if (!info.isFile() || info.nlink !== 1n || info.uid !== BigInt(process.getuid()) || (info.mode & 0o077n) !== 0n ||
            info.size <= 0n || info.size > BigInt(MAX_BYTES)) throw unusable();
        const buffer = Buffer.alloc(Number(info.size) + 1);
        let offset = 0;
        while (offset < buffer.length) {
            const n = fs.readSync(fd, buffer, offset, buffer.length - offset, null);
            if (!n) break;
            offset += n;
        }
        const same = other => ["dev", "ino", "birthtimeNs", "size", "mtimeNs", "ctimeNs"].every(key => other[key] === info[key]);
        if (offset !== Number(info.size) || !same(fs.fstatSync(fd, { bigint: true })) || !same(fs.lstatSync(file, { bigint: true })) ||
            directoryStamp(root) !== stamp) throw unusable();
        return { raw: buffer.subarray(0, offset), identity: [String(info.dev), String(info.ino), String(info.birthtimeNs)] };
    } finally { fs.closeSync(fd); }
}

function decode(raw) {
    const candidate = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw));
    if (!Buffer.from(JSON.stringify(candidate)).equals(raw)) throw unusable();
    return candidate;
}

function encoded(value, size) {
    if (typeof value !== "string" || value.length > Math.ceil(size / 3) * 4 || !segment.test(value)) throw unusable();
    const bytes = Buffer.from(value, "base64url");
    if (bytes.toString("base64url") !== value || bytes.length > size) throw unusable();
    return bytes;
}

// Unmounted reader only. Trusted fixture composition supplies a separately
// pinned assignment authority; this file does not enroll subjects or sign.
function creatorAssignmentSnapshot({ directory, publicKey, maxLifetimeMs, now = Date.now }, { catalogDirectory, creatorKey, realm, catalogStamp, checkBindings }) {
    if (process.platform !== "linux" || typeof directory !== "string" || !path.isAbsolute(directory) || path.resolve(directory) !== directory ||
        directory === catalogDirectory || directory.startsWith(catalogDirectory + path.sep) || catalogDirectory.startsWith(directory + path.sep) ||
        !publicEd25519(publicKey) || !publicEd25519(creatorKey) || fingerprint(publicKey) === fingerprint(creatorKey) ||
        typeof now !== "function" || !Number.isSafeInteger(maxLifetimeMs) || maxLifetimeMs < 1 || maxLifetimeMs > MAX_FIXTURE_LIFETIME) {
        throw new TypeError("Use a distinct private assignment directory, Ed25519 assignment key and bounded fixture lifetime.");
    }
    const root = directoryStamp(directory), issuerKey = fingerprint(creatorKey);
    let maxSequence = 0, latestTime = 0, accepted = null;
    return () => {
        try {
            const { raw, identity } = bytesAt(directory, root);
            const envelope = decode(raw);
            if (!exact(envelope, ["payload", "signature"])) throw unusable();
            const bytes = encoded(envelope.payload, Math.floor(MAX_BYTES * 3 / 4));
            const sig = encoded(envelope.signature, 64);
            if (sig.length !== 64 || !verify(null, Buffer.concat([DOMAIN, bytes]), publicKey, sig)) throw unusable();
            const payload = decode(bytes);
            const current = now();
            if (!Number.isSafeInteger(current) || current < latestTime) throw unusable();
            latestTime = current;
            if (!exact(payload, ["schemaVersion", "realm", "catalogStamp", "issuerKey", "sequence", "issuedAtMs", "expiresAtMs", "bindings"]) ||
                payload.schemaVersion !== 2 || payload.realm !== realm || payload.catalogStamp !== catalogStamp ||
                typeof payload.issuerKey !== "string" || !hex.test(payload.issuerKey) || payload.issuerKey !== issuerKey ||
                !Number.isSafeInteger(payload.sequence) || payload.sequence < 1 || payload.sequence < maxSequence ||
                !Number.isSafeInteger(payload.issuedAtMs) || payload.issuedAtMs < 0 || payload.issuedAtMs > current ||
                !Number.isSafeInteger(payload.expiresAtMs) || payload.expiresAtMs <= payload.issuedAtMs ||
                payload.expiresAtMs - payload.issuedAtMs > maxLifetimeMs) throw unusable();
            const contentSha = hash(raw);
            if (payload.sequence === maxSequence && contentSha !== accepted) throw unusable();
            const bindings = checkBindings(payload.bindings);
            maxSequence = payload.sequence;
            accepted = contentSha;
            // An expired higher snapshot may already have withdrawn older
            // authority. Observe its sequence before refusing stale access.
            if (current >= payload.expiresAtMs) throw unusable();
            return { bindings, revision: hash(JSON.stringify([root, identity, contentSha])) };
        } catch (error) {
            if (error instanceof ContractError || error instanceof TypeError || error instanceof SyntaxError || error.syscall) throw unusable();
            throw error;
        }
    };
}

module.exports = { creatorAssignmentSnapshot };
