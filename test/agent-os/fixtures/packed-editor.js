"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const name = "reviewed fixture café.txt";
const draft = "\uFEFFSaved fixture\r\nExact line ending\r\n";
const route = "/api/files/content";
const textAt = (base, projectId, headers) => fetch(`${base}${route}?${new URLSearchParams({ projectId, path: name, view: "console-editor" })}`,
    { headers, signal: AbortSignal.timeout(5000) });
const save = (base, projectId, headers, version) => fetch(`${base}${route}`, { method: "PUT",
    headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify({ projectId, path: name, content: draft, expected_edit_revision: version }), signal: AbortSignal.timeout(5000) });

async function json(response, status) {
    const bytes = await response.text();
    assert.equal(response.status, status, bytes);
    return JSON.parse(bytes);
}

async function checkEditorOnFirstBoot({ base, location, projectId, headers, reader, distribution }) {
    const url = "/app/files-editor-review.js";
    const module = await fetch(`${base}${url}`, { signal: AbortSignal.timeout(5000) });
    assert.equal(module.status, 200);
    assert.match(module.headers.get("content-type"), /javascript/);
    assert.deepEqual(Buffer.from(await module.arrayBuffer()), fs.readFileSync(path.join(distribution, "web/public", url)));
    const file = path.join(location, name);
    const initial = "initial fixture\r\n";
    const intervened = "another fixture revision\r\n";
    const mostRecent = "latest fixture revision\r\n";
    fs.writeFileSync(file, initial, { flag: "wx", mode: 0o600 });
    const opened = await json(await textAt(base, projectId, headers), 200);
    assert.equal(opened.content, initial);
    assert.match(opened.editRevision, /^[a-f0-9]{64}$/);
    const notAuthorized = await json(await save(base, projectId, reader, opened.editRevision), 403);
    assert.equal(notAuthorized.currentTextExcerpt, undefined);
    fs.writeFileSync(file, intervened, { mode: 0o600 });
    const first = await json(await save(base, projectId, headers, opened.editRevision), 409);
    assert.deepEqual(first.currentTextExcerpt, { text: intervened, truncated: false });
    fs.writeFileSync(file, mostRecent, { mode: 0o600 });
    const second = await json(await save(base, projectId, headers, first.currentEditRevision), 409);
    assert.deepEqual(second.currentTextExcerpt, { text: mostRecent, truncated: false });
    assert.equal(fs.readFileSync(file, "utf8"), mostRecent);
    const accepted = await json(await save(base, projectId, headers, second.currentEditRevision), 200);
    assert.deepEqual(fs.readFileSync(file), Buffer.from(draft));
    assert.equal(accepted.entry.created, false);
    return accepted.entry.editRevision;
}

async function checkEditorAfterRestart({ base, projectId, headers, reader, expected }) {
    const opened = await json(await textAt(base, projectId, headers), 200);
    assert.equal(opened.editRevision, expected);
    assert.equal(opened.content, draft);
    const denied = await json(await textAt(base, projectId, reader), 403);
    assert.equal(denied.content, undefined);
    console.log("Packed Console editor served the exact review asset, kept newer bytes on a second conflict, and read the exact accepted text after Core restart.");
}

module.exports = { checkEditorOnFirstBoot, checkEditorAfterRestart };
