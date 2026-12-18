"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { isatty } = require("node:tty");
const { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } = require("node:crypto");
const { ContractError } = require("./Contracts");

const KEY_BYTES = 32, SALT_BYTES = 32, NONCE_BYTES = 12, TAG_BYTES = 16;
const sha256 = buffer => createHash("sha256").update(buffer).digest("hex");

// Each backup format pins a distinct header and key-derivation context.
// Format details are chosen at build time, never by the archive or caller.
function sealedBackupCodec({ magic, context, suffix, maxPlaintext, codePrefix, failureMessage, platformMessage }) {
    const MAGIC = Buffer.from(magic, "ascii");
    const CONTEXT = Buffer.from(context, "ascii");
    const HEADER_BYTES = MAGIC.length + SALT_BYTES + NONCE_BYTES;
    const MAX_FILE = HEADER_BYTES + maxPlaintext + TAG_BYTES;
    const bad = (name, message) => new ContractError(`${codePrefix}_${name}`, message);
    const invalid = () => bad("SEALED_INVALID", failureMessage);
    const keyError = () => bad("KEY", "Provide exactly 32 bytes of a separate random key through the selected input stream.");

    function requireLinux() {
        if (process.platform !== "linux" || process.getuid() !== process.geteuid()) {
            throw bad("SEALED_PLATFORM", platformMessage);
        }
    }

    function keyBytes(key) {
        if (!Buffer.isBuffer(key) || key.length !== KEY_BYTES) throw keyError();
        return key;
    }

    function readKey(fd) {
        requireLinux();
        if (!Number.isInteger(fd) || fd < 0 || isatty(fd)) throw keyError();
        const scratch = Buffer.alloc(KEY_BYTES + 1);
        try {
            let used = 0;
            while (used < scratch.length) {
                const size = fs.readSync(fd, scratch, used, scratch.length - used, null);
                if (size === 0) break;
                used += size;
            }
            if (used !== KEY_BYTES) throw keyError();
            return Buffer.from(scratch.subarray(0, used));
        } catch (error) { if (error instanceof ContractError) throw error; throw keyError(); }
        finally { scratch.fill(0); }
    }

    function fileName(file) {
        requireLinux();
        if (typeof file !== "string" || !file.endsWith(suffix) || path.basename(file) === suffix) {
            throw bad("BACKUP_NAME", `Use an encrypted backup file ending in ${suffix}.`);
        }
    }

    function privateDirectory(directory) {
        requireLinux();
        const err = () => bad("SEALED_DESTINATION", "Use an existing private directory owned by this Linux account. No file was changed.");
        try {
            const info = fs.lstatSync(directory);
            if (!info.isDirectory() || info.uid !== process.getuid() || (info.mode & 0o077) || fs.realpathSync(directory) !== path.resolve(directory)) throw err();
        } catch (error) { if (error instanceof ContractError) throw error; throw err(); }
    }

    function keyFor(rootKey, salt) {
        return Buffer.from(hkdfSync("sha256", keyBytes(rootKey), salt, CONTEXT, KEY_BYTES));
    }

    function seal(payload, rootKey) {
        const salt = randomBytes(SALT_BYTES), nonce = randomBytes(NONCE_BYTES);
        const header = Buffer.concat([MAGIC, salt, nonce]);
        const plain = Buffer.from(JSON.stringify(payload), "utf8");
        let key;
        try {
            if (!plain.length || plain.length > maxPlaintext) throw invalid();
            key = keyFor(rootKey, salt);
            const cipher = createCipheriv("aes-256-gcm", key, nonce, { authTagLength: TAG_BYTES });
            cipher.setAAD(header);
            return Buffer.concat([header, cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
        } finally { plain.fill(0); key?.fill(0); }
    }

    function readBytes(file) {
        let fd;
        try {
            if (fs.realpathSync(file) !== path.resolve(file)) throw invalid();
            fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
            const details = fs.fstatSync(fd);
            if (!details.isFile() || details.size <= HEADER_BYTES + TAG_BYTES || details.size > MAX_FILE) throw invalid();
            const bytes = Buffer.alloc(details.size + 1);
            let total = 0;
            while (total < bytes.length) {
                const n = fs.readSync(fd, bytes, total, bytes.length - total, total);
                if (n === 0) break;
                total += n;
            }
            if (total !== details.size || fs.fstatSync(fd).size !== details.size) throw invalid();
            return bytes.subarray(0, total);
        } catch (error) { if (error instanceof ContractError) throw error; throw invalid(); }
        finally { if (fd !== undefined) fs.closeSync(fd); }
    }

    function openSealed(file, rootKey) {
        requireLinux();
        keyBytes(rootKey);
        const bytes = readBytes(file);
        if (!bytes.subarray(0, MAGIC.length).equals(MAGIC)) throw invalid();
        const salt = bytes.subarray(MAGIC.length, MAGIC.length + SALT_BYTES);
        const nonce = bytes.subarray(MAGIC.length + SALT_BYTES, HEADER_BYTES);
        const key = keyFor(rootKey, salt);
        let partial, tail, clear;
        try {
            const decipher = createDecipheriv("aes-256-gcm", key, nonce, { authTagLength: TAG_BYTES });
            decipher.setAAD(bytes.subarray(0, HEADER_BYTES));
            decipher.setAuthTag(bytes.subarray(-TAG_BYTES));
            partial = decipher.update(bytes.subarray(HEADER_BYTES, -TAG_BYTES));
            // Never parse, validate or restore unauthenticated bytes from update().
            tail = decipher.final();
            clear = Buffer.concat([partial, tail]);
            const payload = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(clear));
            return { payload, checksum: sha256(bytes) };
        } catch { throw invalid(); }
        finally { key.fill(0); partial?.fill(0); tail?.fill(0); clear?.fill(0); }
    }

    return Object.freeze({ fileName, openSealed, privateDirectory, readKey, seal, sha256 });
}

module.exports = { sealedBackupCodec };
