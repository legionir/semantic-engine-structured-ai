"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { ContractError, validate } = require("./Contracts");
const { checkedBytes, parseEnvelope, publishCheckedBytes } = require("./BackupFiles");
const { sealedBackupCodec } = require("./SealedBackupCodec");

const format = "agent-os-sealed-static-package";
const plainSuffix = ".agent-os-package.json";
const portableCodec = import("../../web/public/shared/portable-package.mjs");
// Portable v1 has at most 32 KiB of payload plus its 256-byte envelope.
const rawLimit = 33_024;
const codec = sealedBackupCodec({ magic: "AgentOS Portable Package\0v1\0", context: "agent-os:portable-package:aes-256-gcm:v1",
    suffix: ".agent-os-package.aosenc", maxPlaintext: Math.ceil(rawLimit / 3) * 4 + 256, codePrefix: "OS_PACKAGE_SEAL",
    failureMessage: "Could not authenticate this encrypted static package. Check the file and key. Nothing was recovered.",
    platformMessage: "Encrypted static packages are currently supported only in the Linux local operator preview." });
const bad = (code, message) => new ContractError(`OS_PACKAGE_SEAL_${code}`, message);
const invalid = () => bad("INVALID", "Use a supported static portable package. No file was written.");
const review = () => bad("REVIEW", "Use the exact SHA-256 from the current preview or verification. No file was written.");

function plainName(file) {
    if (typeof file !== "string" || !file.endsWith(plainSuffix) || path.basename(file) === plainSuffix) throw invalid();
}

function privateBundle(file) {
    plainName(file);
    codec.privateDirectory(path.dirname(file));
    let fd;
    try {
        fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
        const before = fs.fstatSync(fd, { bigint: true });
        if (!before.isFile() || before.size <= 0n || before.size > BigInt(rawLimit) || before.nlink !== 1n ||
            before.uid !== BigInt(process.getuid()) || (before.mode & 0o077n)) throw invalid();
        const buffer = Buffer.alloc(Number(before.size) + 1);
        try {
            let offset = 0;
            while (offset < buffer.length) {
                const count = fs.readSync(fd, buffer, offset, buffer.length - offset, null);
                if (!count) break;
                offset += count;
            }
            const same = info => ["dev", "ino", "size", "mtimeNs", "ctimeNs"].every(key => before[key] === info[key]);
            if (offset !== Number(before.size) || !same(fs.fstatSync(fd, { bigint: true })) || !same(fs.lstatSync(file, { bigint: true }))) throw invalid();
            return Buffer.from(buffer.subarray(0, offset));
        } finally { buffer.fill(0); }
    } catch (error) { if (error instanceof ContractError) throw error; throw invalid(); }
    finally { if (fd !== undefined) fs.closeSync(fd); }
}

function checkedBundle(portable, bytes) {
    try {
        const { payload } = parseEnvelope(bytes, Math.min(rawLimit, portable.MAX_BUNDLE));
        const { id, version, type } = validate("manifest", portable.toManifest(payload));
        return { packageId: id, version, type, packageSha256: codec.sha256(bytes) };
    } catch (error) {
        if (error instanceof ContractError || error instanceof portable.PackageFormatError) throw invalid();
        throw error;
    }
}

function readSealed(portable, file, key) {
    const { payload, checksum } = codec.openSealed(file, key);
    if (!payload || payload.format !== format || payload.bundleVersion !== 1 || typeof payload.portableBytes !== "string" ||
        Object.keys(payload).length !== 3 || payload.portableBytes.length > Math.ceil(rawLimit / 3) * 4) throw invalid();
    const bytes = Buffer.from(payload.portableBytes, "base64");
    try {
        if (bytes.toString("base64") !== payload.portableBytes) throw invalid();
        return { bytes, summary: { ...checkedBundle(portable, bytes), ciphertextSha256: checksum, activation: "none" } };
    } catch (error) { bytes.fill(0); throw error; }
}

function matches(expected, actual) {
    if (typeof expected !== "string" || expected.length !== 64 || !/^[a-f0-9]{64}$/.test(expected) || expected !== actual) throw review();
}

function publish(file, bytes, verify) {
    try { publishCheckedBytes(file, bytes, verify); }
    catch (error) {
        if (error.code === "EEXIST") throw bad("EXISTS", "The destination already exists and was not replaced.");
        if (error instanceof ContractError) throw error;
        throw bad("IO", "Could not publish the new private file. Existing files were not replaced.");
    }
}

async function previewSeal(file) {
    const portable = await portableCodec;
    const bytes = privateBundle(file);
    try { return { ...checkedBundle(portable, bytes), activation: "none" }; }
    finally { bytes.fill(0); }
}

async function sealPackage(file, target, expected, key) {
    const portable = await portableCodec;
    codec.fileName(target);
    codec.privateDirectory(path.dirname(target));
    const bytes = privateBundle(file);
    let encrypted;
    try {
        const summary = checkedBundle(portable, bytes);
        matches(expected, summary.packageSha256);
        encrypted = codec.seal({ format, bundleVersion: 1, portableBytes: bytes.toString("base64") }, key);
        let verified;
        publish(target, encrypted, staged => {
            const check = readSealed(portable, staged, key);
            try { if (!check.bytes.equals(bytes)) throw invalid(); verified = check.summary; }
            finally { check.bytes.fill(0); }
        });
        return verified;
    } finally { bytes.fill(0); encrypted?.fill(0); }
}

async function verifySealed(file, key) {
    const portable = await portableCodec;
    codec.fileName(file);
    const { bytes, summary } = readSealed(portable, file, key);
    bytes.fill(0);
    return summary;
}

async function unsealPackage(file, target, expected, key) {
    const portable = await portableCodec;
    codec.fileName(file);
    plainName(target);
    codec.privateDirectory(path.dirname(target));
    const { bytes, summary } = readSealed(portable, file, key);
    try {
        matches(expected, summary.ciphertextSha256);
        publish(target, bytes, staged => checkedBytes(staged, bytes));
        return summary;
    } finally { bytes.fill(0); }
}

module.exports = { previewSeal, sealPackage, verifySealed, unsealPackage, readPackageSealKey: codec.readKey };
