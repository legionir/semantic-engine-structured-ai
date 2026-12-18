"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

async function checkPackedFileSearch({ base, location, projectId, headers, reader }) {
    const folder = "filename search fixture café";
    const directory = path.join(location, folder);
    fs.mkdirSync(directory);
    const names = Array.from({ length: 105 }, (_, index) => `disposable-${index}.txt`);
    for (const name of names) fs.writeFileSync(path.join(directory, name), "Original packed file\n");
    async function get(endpoint, params, auth, status) {
        const result = await fetch(`${base}/api/files${endpoint}?${new URLSearchParams({ projectId, ...params })}`, {
            headers: auth, signal: AbortSignal.timeout(5000)
        });
        const bytes = await result.text();
        assert.equal(result.status, status, bytes);
        return JSON.parse(bytes);
    }
    const scope = { path: folder, view: "desktop-listed" };
    const sample = await get("", scope, headers, 200);
    assert.equal(sample.entries.length, 100);
    assert.equal(sample.truncated, true);
    const firstNames = new Set(sample.entries.map(entry => entry.name));
    const beyond = names.find(name => !firstNames.has(name));
    assert.ok(beyond, "Search must exercise a file outside the initial listing.");
    const nested = path.join(directory, "nested");
    fs.mkdirSync(nested);
    fs.writeFileSync(path.join(nested, beyond), "Neither search nor preview should read this nested fixture\n");
    const term = { ...scope, name_query: beyond };
    const refused = await get("", term, reader, 403);
    assert.equal(refused.entries, undefined);
    const saved = await get("", term, headers, 200);
    assert.equal(saved.root, undefined);
    assert.deepEqual(saved.entries.map(entry => entry.path), [`${folder}/${beyond}`]);
    const [found] = saved.entries;
    assert.match(found.revision, /^[a-f0-9]{64}$/);
    const write = path.join(directory, ".next-fixture");
    fs.writeFileSync(write, "New packed file\n", { flag: "wx" });
    fs.renameSync(write, path.join(directory, beyond));
    const stale = await get("/content", { path: found.path, expected_revision: found.revision }, headers, 409);
    assert.equal(stale.content, undefined);
    const [current] = (await get("", term, headers, 200)).entries;
    assert.equal(current.path, found.path);
    assert.notEqual(current.revision, found.revision);
    const preview = await get("/content", { path: current.path, expected_revision: current.revision }, headers, 200);
    assert.equal(preview.content, "New packed file\n");
    console.log("Packed filename search found an unlisted exact-project file, refused the scoped and stale reads, and opened only the newly selected result.");
}

module.exports = { checkPackedFileSearch };
