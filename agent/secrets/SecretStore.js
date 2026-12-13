"use strict";

/*
|--------------------------------------------------------------------------
| Secret Store (roadmap P4-01)
|--------------------------------------------------------------------------
|
| Tokens an MCP server needs (a GitHub PAT, a search API key) are kept
| here instead of in a configuration file. The store is one file in the
| data home, encrypted with AES-256-GCM:
|
|   <data home>/secrets.enc    the encrypted names and values
|   <data home>/secrets.key    the 32-byte key, created on first use
|
| SECRET_STORE_KEY replaces the key file with a passphrase from the
| environment. A process the model starts never sees it: ChildEnvironment
| drops every credential-looking name, and nothing in the store is ever
| handed to a tool.
|
| A configuration refers to a value as ${secret:NAME}; only operator
| configuration may (McpConfigValidator). The console can list the names,
| add and delete; there is deliberately no route or tool that returns a
| value. Every value held here is masked by EventRedactor wherever the
| runtime writes or answers text: the log, the journal, API responses.
|--------------------------------------------------------------------------
*/

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { EventEmitter } = require("events");

const settings = require("../config");
const AtomicFile = require("../persistence/AtomicFile");
const { isReserved, matches, newName } = require("../providers/ProviderCredential");

const NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const FORMAT_VERSION = "2";
const ALGORITHM = "aes-256-gcm";

const changes = new EventEmitter();

let cache = null;


function dataHome() {
    return require("../projects/ProjectStore").resolveDataHome();
}


function storeFile() {
    return path.join(dataHome(), "secrets.enc");
}


/* plan S9: the key may live outside the data home (SECRET_STORE_KEY_FILE),
   so a copy of the data home alone does not open the store */
function keyFile() {
    const configured = String(settings.get("SECRET_STORE_KEY_FILE") || "").trim();
    return configured ? path.resolve(configured) : path.join(dataHome(), "secrets.key");
}


function maxValueChars() {
    return 16384;
}


function writePrivate(file, data) {

    /* plan D1: private (0600), unique temp name, renamed into place */
    AtomicFile.writeFile(file, data, { mode: 0o600 });
}


/*
| The key: a passphrase from SECRET_STORE_KEY, stretched with scrypt and
| the store's own random salt (kept in the file's header, plan S9; a
| version 1 store used one fixed salt and is rewritten with a random one
| on its next write), otherwise the key file, which is created the first
| time a secret is written.
*/

const LEGACY_SALT = "structured-ai/secret-store/v1";


function derive(passphrase, salt) {
    return crypto.scryptSync(passphrase, salt, 32);
}


function key({ create = false, salt = LEGACY_SALT } = {}) {

    const passphrase = settings.get("SECRET_STORE_KEY");

    if (typeof passphrase === "string" && passphrase.length > 0) {
        return derive(passphrase, salt);
    }

    const file = keyFile();

    if (fs.existsSync(file)) {

        const raw = Buffer.from(fs.readFileSync(file, "utf8").trim(), "base64");

        if (raw.length !== 32) {
            throw new Error(`the secret store key at ${file} is damaged (expected 32 bytes)`);
        }

        return raw;
    }

    if (!create) {
        return null;
    }

    const fresh = crypto.randomBytes(32);

    writePrivate(file, `${fresh.toString("base64")}\n`);

    return fresh;
}


function emptyDocument() {
    return { secrets: {} };
}


function fileStamp(file) {
    try {
        const stat = fs.statSync(file);
        return `${stat.mtimeMs}:${stat.size}`;
    } catch {
        return null;
    }
}


function readDocument() {

    const file = storeFile();
    const stamp = fileStamp(file);

    if (!stamp) {
        cache = { file, stamp: null, document: emptyDocument() };
        return cache.document;
    }

    if (cache && cache.file === file && cache.stamp === stamp) {
        return cache.document;
    }

    let envelope;

    try {
        envelope = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch (error) {
        throw new Error(`the secret store at ${file} is not readable: ${error.message}`);
    }

    const secretKey = key({ salt: envelope.salt ? Buffer.from(envelope.salt, "base64") : LEGACY_SALT });

    if (!secretKey) {
        throw new Error(
            `the secret store at ${file} exists but its key does not (${keyFile()}); ` +
            "restore the key file or set SECRET_STORE_KEY"
        );
    }

    let document;

    try {

        const decipher = crypto.createDecipheriv(
            ALGORITHM,
            secretKey,
            Buffer.from(envelope.iv, "base64")
        );

        decipher.setAuthTag(Buffer.from(envelope.tag, "base64"));

        const plain = Buffer.concat([
            decipher.update(Buffer.from(envelope.data, "base64")),
            decipher.final()
        ]).toString("utf8");

        document = JSON.parse(plain);

    } catch {
        throw new Error(
            `the secret store at ${file} could not be decrypted ` +
            "(a different SECRET_STORE_KEY, or a damaged key file)"
        );
    }

    if (!document || typeof document.secrets !== "object" || document.secrets === null) {
        document = emptyDocument();
    }

    cache = { file, stamp, document };

    return document;
}


function writeDocument(document) {

    const salt = crypto.randomBytes(16);
    const secretKey = key({ create: true, salt });
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv(ALGORITHM, secretKey, iv);

    const data = Buffer.concat([
        cipher.update(JSON.stringify(document), "utf8"),
        cipher.final()
    ]);

    const envelope = {
        version: FORMAT_VERSION,
        algorithm: ALGORITHM,
        salt: salt.toString("base64"),
        iv: iv.toString("base64"),
        tag: cipher.getAuthTag().toString("base64"),
        data: data.toString("base64")
    };

    const file = storeFile();

    writePrivate(file, `${JSON.stringify(envelope)}\n`);

    cache = { file, stamp: fileStamp(file), document };
}


function resetRedaction() {
    require("../events/EventRedactor").resetKnownSecrets();
}


function changed(name, action) {

    /* the redactor recomputes within a second anyway; its reset cannot fail */
    resetRedaction();

    changes.emit("change", { name, action });
}


function checkName(name) {

    const value = String(name ?? "").trim();

    if (!NAME_PATTERN.test(value)) {
        const error = new Error(
            `"${value}" is not a usable secret name; use letters, digits and underscore, starting with a letter or underscore (at most 64)`
        );
        error.status = 400;
        throw error;
    }

    return value;
}


/* names and dates only: a value never leaves this module through list() */
function list() {

    const document = readDocument();

    return Object.entries(document.secrets)
        .filter(([name]) => !isReserved(name))
        .map(([name, entry]) => ({
            name,
            created_at: entry.created_at || null,
            updated_at: entry.updated_at || null,
            length: typeof entry.value === "string" ? entry.value.length : 0
        }))
        .sort((a, b) => a.name.localeCompare(b.name));
}


function has(name) {

    if (isReserved(name)) return false;
    try {
        return Object.prototype.hasOwnProperty.call(readDocument().secrets, String(name));
    } catch {
        return false;
    }
}


/*
| Internal: used by McpConfigValidator to resolve ${secret:NAME} in
| operator configuration, and by ProjectClone for the token of a clone
| (sent to git through its environment). No route and no tool returns it.
*/
function resolve(name) {
    if (isReserved(name)) return undefined;
    return valueOf(name);
}


function valueOf(name) {

    const entry = readDocument().secrets[String(name)];

    return entry && typeof entry.value === "string" ? entry.value : undefined;
}


function genericName(name) {
    const checked = checkName(name);
    if (isReserved(checked)) {
        throw Object.assign(new Error("Manage this credential from its provider settings."), { status: 403 });
    }
    return checked;
}


function set(name, value) {
    return setValue(genericName(name), value);
}


function setValue(checked, value) {

    if (typeof value !== "string" || value.length === 0) {
        const error = new Error(`secret "${checked}" needs a non-empty value`);
        error.status = 400;
        throw error;
    }

    if (value.length > maxValueChars()) {
        const error = new Error(`secret "${checked}" is longer than ${maxValueChars()} characters`);
        error.status = 400;
        throw error;
    }

    const document = readDocument();
    const now = new Date().toISOString();
    const previous = Object.hasOwn(document.secrets, checked) ? document.secrets[checked] : null;
    const next = {
        secrets: {
            ...document.secrets,
            [checked]: {
                value,
                created_at: previous?.created_at || now,
                updated_at: now
            }
        }
    };

    writeDocument(next);
    if (isReserved(checked)) resetRedaction();
    else changed(checked, previous ? "updated" : "created");

    return { name: checked, created: !previous };
}


function remove(name) {
    return removeValue(genericName(name));
}


function removeValue(checked) {
    const document = readDocument();

    if (!Object.prototype.hasOwnProperty.call(document.secrets, checked)) {
        return false;
    }

    const secrets = { ...document.secrets };

    delete secrets[checked];

    writeDocument({ secrets });
    if (isReserved(checked)) resetRedaction();
    else changed(checked, "deleted");

    return true;
}


/* Provider keys are never resolved by the general-purpose secret API. A
   fresh name makes failed settings writes inert even if cleanup fails. */
function createProviderKey(binding, value) {
    const name = newName(binding);
    if (Object.hasOwn(readDocument().secrets, name)) throw new Error("provider credential name collision");
    setValue(name, value);
    return name;
}


function resolveProviderKey(name, binding) {
    return matches(name, binding) ? valueOf(name) : undefined;
}


function discardProviderKey(name, binding) {
    return matches(name, binding) && removeValue(name);
}


/* every stored value, for masking (EventRedactor); never fails */
function values() {

    try {
        return Object.values(readDocument().secrets)
            .map(entry => entry && entry.value)
            .filter(value => typeof value === "string" && value.length > 0);
    } catch {
        return [];
    }
}


/* the ${secret:NAME} references inside a (raw) definition */
function referencesIn(value, into = new Set()) {

    if (typeof value === "string") {
        for (const match of value.matchAll(/\$\{secret:([A-Za-z_][A-Za-z0-9_]*)\}/g)) {
            into.add(match[1]);
        }
    } else if (Array.isArray(value)) {
        value.forEach(item => referencesIn(item, into));
    } else if (value && typeof value === "object") {
        Object.values(value).forEach(item => referencesIn(item, into));
    }

    return into;
}


function resetCache() {
    cache = null;
}


module.exports = {
    NAME_PATTERN,
    changes,
    storeFile,
    keyFile,
    checkName,
    list,
    has,
    resolve,
    set,
    remove,
    createProviderKey,
    resolveProviderKey,
    discardProviderKey,
    values,
    referencesIn,
    resetCache,
    _internal: { derive, LEGACY_SALT }
};
