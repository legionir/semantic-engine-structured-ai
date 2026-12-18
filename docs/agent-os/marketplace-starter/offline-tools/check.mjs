// Trusted, read-only local reviewer tool. No network, subprocess or writes.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { inspectInput, MAX_BUNDLE } from "./portable-package.mjs";

const ID = /^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*(?![\s\S])/;
const VERSION = /^(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})(?![\s\S])/;
const HASH = /^[0-9a-f]{64}(?![\s\S])/;
const BASE_FIELDS = ["catalogId", "packageId", "version", "artifactSha256"];
const ENTRY_FIELDS = [...BASE_FIELDS, "type", "name", "path"];
const is = (value, pattern, length) => typeof value === "string" && value.length <= length && pattern.test(value);
const same = (first, second, fields) => fields.every(field => first[field] === second[field]);
const key = ({ catalogId, version }) => `${catalogId}@${version}`;
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const entryPath = ({ catalogId, version }) => `entries/${catalogId}/${version}/package.json`;

function shape(object, fields) {
    return object && typeof object === "object" && !Array.isArray(object) &&
        Object.keys(object).length === fields.length && fields.every(field => Object.hasOwn(object, field));
}

function localDirectory(value) {
    const resolved = path.resolve(value);
    assert.ok(fs.realpathSync(resolved) === resolved && fs.lstatSync(resolved).isDirectory(), "Choose an ordinary local directory.");
    return resolved;
}

function bytesAt(file, cap) {
    const absolute = path.resolve(file);
    assert.ok(fs.realpathSync(absolute) === absolute && fs.lstatSync(absolute).isFile(), "Choose an ordinary local file, not a link.");
    const { O_RDONLY, O_NONBLOCK = 0, O_NOFOLLOW = 0 } = fs.constants;
    const handle = fs.openSync(absolute, O_RDONLY | O_NONBLOCK | O_NOFOLLOW);
    try {
        const start = fs.fstatSync(handle);
        assert.ok(start.isFile() && start.size > 0 && start.size <= cap, "File exceeds the review limit or is empty.");
        const bytes = Buffer.alloc(start.size + 1);
        let size = 0;
        while (size < bytes.length) {
            const n = fs.readSync(handle, bytes, size, bytes.length - size, null);
            if (!n) break;
            size += n;
        }
        const identity = ["dev", "ino", "size", "mtimeMs", "ctimeMs", "mode"];
        assert.ok(size === start.size && same(start, fs.fstatSync(handle), identity) && same(start, fs.lstatSync(absolute), identity), "File changed during review.");
        return bytes.subarray(0, size);
    } finally { fs.closeSync(handle); }
}

function json(bytes) {
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    const parsed = JSON.parse(text);
    const formats = [JSON.stringify(parsed), JSON.stringify(parsed, null, 2)];
    assert.ok(formats.some(format => text === format || text === `${format}\n`), "Use compact JSON or two-space JSON with LF line endings and no duplicate keys.");
    return parsed;
}

async function review(catalogId, filename) {
    assert.ok(is(catalogId, ID, 64), "Choose a valid catalog ID, up to 64 lowercase characters.");
    const bytes = bytesAt(filename, MAX_BUNDLE);
    const selected = await inspectInput(json(bytes));
    assert.equal(selected.direction, "restore", "Submit a checksummed portable static package, not a bare manifest.");
    const { id: packageId, version, name, type, body } = selected.definition;
    const entry = { catalogId, packageId, version, name, type, artifactSha256: digest(bytes) };
    return { entry: { ...entry, path: entryPath(entry) }, payloadSha256: selected.sha256, textToReview: body };
}

function metadata(row) {
    assert.ok(is(row.catalogId, ID, 64) && is(row.packageId, ID, 100) && is(row.version, VERSION, 29) &&
        is(row.artifactSha256, HASH, 64), "Invalid catalog ID, package ID, version or artifact digest.");
}

function eachEntry(directory, visit) {
    const dir = fs.opendirSync(directory);
    try {
        for (let item; (item = dir.readSync());) visit(item);
    } finally { dir.closeSync(); }
}

function governance(root) {
    const controls = new Map();
    const track = relative => controls.set(relative, digest(bytesAt(path.join(root, relative), 64 * 1024)));
    eachEntry(root, item => {
        if (["catalog.json", "entries", ".git"].includes(item.name)) return;
        if (item.name === ".github" && item.isDirectory()) {
            eachEntry(path.join(root, item.name), child => {
                assert.ok(child.isFile() && child.name === "PULL_REQUEST_TEMPLATE.md", "No workflows or additional GitHub files are allowed in this starter.");
                track(`.github/${child.name}`);
            });
        } else {
            assert.ok(item.isFile() && ["README.md", "CONTRIBUTING.md", "POLICY.md", "LICENSE", "NOTICE"].includes(item.name), "Unexpected catalog root file.");
            track(item.name);
        }
    });
    return controls;
}

function checkTree(root, files) {
    const dirs = new Set();
    for (const file of files) {
        dirs.add(path.posix.dirname(file));
        dirs.add(path.posix.dirname(path.posix.dirname(file)));
    }
    const found = new Set();
    function visit(directory) {
        eachEntry(path.join(root, directory), item => {
            const relative = `${directory}/${item.name}`;
            if (item.isDirectory()) {
                assert.ok(dirs.has(relative), "Entries contains an unindexed directory.");
                visit(relative);
            } else {
                assert.ok(item.isFile() && files.has(relative), "Entries contains an unindexed or non-regular file.");
                found.add(relative);
            }
        });
    }
    const entries = path.join(root, "entries");
    const directory = fs.lstatSync(entries, { throwIfNoEntry: false });
    if (directory) {
        assert.ok(directory.isDirectory(), "Entries must be an ordinary directory.");
        visit("entries");
    }
    assert.equal(found.size, files.size, "An indexed artifact was missing.");
}

async function readIndex(directory) {
    const root = localDirectory(directory);
    const controls = governance(root);
    const indexBytes = bytesAt(path.join(root, "catalog.json"), 256 * 1024);
    const index = json(indexBytes);
    assert.ok(shape(index, ["schemaVersion", "entries", "withdrawn"]) && index.schemaVersion === 1 &&
        Array.isArray(index.entries) && Array.isArray(index.withdrawn) && index.entries.length + index.withdrawn.length <= 500, "Invalid or oversized v1 index.");
    const entries = new Map(), withdrawn = new Map(), ids = new Map(), files = new Set();
    function add(row, isWithdrawn) {
        assert.ok(shape(row, isWithdrawn ? BASE_FIELDS : ENTRY_FIELDS), "Unexpected index fields.");
        metadata(row);
        if (ids.has(row.catalogId)) assert.equal(ids.get(row.catalogId), row.packageId, "A catalog ID cannot identify a different package.");
        else ids.set(row.catalogId, row.packageId);
        const rowKey = key(row);
        assert.ok(!entries.has(rowKey) && !withdrawn.has(rowKey), "This catalog ID and version is already listed or withdrawn.");
        if (!isWithdrawn) {
            assert.equal(row.path, entryPath(row), "Artifact path must match the catalog ID and version exactly.");
            files.add(row.path);
        }
        (isWithdrawn ? withdrawn : entries).set(rowKey, row);
    }
    for (const row of index.entries) add(row, false);
    for (const row of index.withdrawn) add(row, true);
    checkTree(root, files);
    for (const row of entries.values()) {
        const { entry } = await review(row.catalogId, path.join(root, row.path));
        assert.ok(same(row, entry, ENTRY_FIELDS), "Index metadata or exact-file digest disagrees with the checked package.");
    }
    const inventory = [...controls, ["catalog.json", digest(indexBytes)],
        ...Array.from(entries.values(), row => [row.path, row.artifactSha256])];
    inventory.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
    const snapshotSha256 = digest(JSON.stringify(["agent-os-catalog-snapshot/v1", inventory]));
    return { entries, withdrawn, ids, controls, snapshotSha256 };
}

function checkChange(current, previous) {
    const changes = [];
    for (const [rowKey, row] of previous.withdrawn) {
        assert.ok(current.withdrawn.has(rowKey) && same(current.withdrawn.get(rowKey), row, BASE_FIELDS), "A withdrawal record is immutable.");
    }
    for (const [rowKey, row] of previous.entries) {
        if (current.entries.has(rowKey)) assert.ok(same(current.entries.get(rowKey), row, ENTRY_FIELDS), "A listed version cannot change its bytes or metadata.");
        else {
            assert.ok(current.withdrawn.has(rowKey) && same(current.withdrawn.get(rowKey), row, BASE_FIELDS), "Remove a listing only by adding its exact withdrawal record.");
            changes.push({ action: "withdraw", entry: rowKey });
        }
    }
    for (const [id, packageId] of previous.ids) assert.equal(current.ids.get(id), packageId, "A catalog ID cannot be reassigned or erased.");
    for (const rowKey of current.withdrawn.keys()) {
        assert.ok(previous.entries.has(rowKey) || previous.withdrawn.has(rowKey), "A withdrawal needs a previous reviewed listing.");
    }
    for (const rowKey of current.entries.keys()) if (!previous.entries.has(rowKey)) changes.push({ action: "list", entry: rowKey });
    assert.ok(changes.length <= 1, "Review one catalog listing or withdrawal per change.");
    if (changes.length) assert.deepEqual(current.controls, previous.controls, "Review governance changes separately from listings or withdrawals.");
    return changes;
}

async function main(args) {
    const [command, first, second, third] = args;
    const usage = "Use review CATALOG_ID PACKAGE_FILE, index CATALOG_DIR [PREVIOUS_CATALOG_DIR], or receipt list|withdraw CANDIDATE_DIR BASE_DIR.";
    if (command === "receipt") {
        assert.ok(args.length === 4 && ["list", "withdraw"].includes(first) && second && third, usage);
        const base = await readIndex(third);
        const candidate = await readIndex(second);
        const changes = checkChange(candidate, base);
        assert.ok(changes.length === 1 && changes[0].action === first, `Expected exactly one ${first} action.`);
        const entry = (first === "list" ? candidate : base).entries.get(changes[0].entry);
        return {
            schemaVersion: 1, action: first, baseSnapshotSha256: base.snapshotSha256,
            candidateSnapshotSha256: candidate.snapshotSha256, entry,
            authorizationChecked: false, published: false,
        };
    }
    assert.ok(first && ((command === "review" && args.length === 3 && second) ||
        (command === "index" && (args.length === 2 || (args.length === 3 && second)))), usage);
    if (command === "review") return review(first, second);
    const current = await readIndex(first);
    const changes = second ? checkChange(current, await readIndex(second)) : undefined;
    return { valid: true, listed: current.entries.size, withdrawn: current.withdrawn.size, ...(changes ? { changes } : {}),
        authorizationChecked: false, published: false };
}

main(process.argv.slice(2)).then(result => console.log(JSON.stringify(result, null, 2))).catch(cause => {
    console.error(cause.message);
    process.exitCode = 1;
});
