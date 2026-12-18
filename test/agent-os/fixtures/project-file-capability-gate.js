"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { gzipSync } = require("node:zlib");

async function checkProjectFileCapabilities({ call, expect, project, root, sibling, scoped, admin }) {
    const archive = "capability fixture.txt.gz", expanded = "capability fixture.txt";
    const fixtureText = "Synthetic archive text for the file capability fixture.";
    fs.writeFileSync(path.join(root, archive), gzipSync(fixtureText));
    const state = dir => fs.readdirSync(dir).sort().map(name => [name, fs.readFileSync(path.join(dir, name))]);
    const before = state(root), untouched = state(sibling);
    const query = (suffix, file, extra) => `/api/files${suffix}?${new URLSearchParams({ projectId: project, path: file, ...extra })}`;
    const extract = { method: "POST", input: { projectId: project, path: archive } };
    const routes = [
        [query("", "."), "GET"], [query("", ".", { view: "desktop-listed", name_query: "memo" }), "GET"],
        [query("/content", "memo.txt"), "GET"], [query("/content", "memo.txt", { view: "console-editor" }), "GET"],
        [query("/download", "memo.txt"), "GET"], ["/api/files", "POST", { projectId: project, path: "candidate.txt", type: "file", content: "fixture" }],
        [query("", "memo.txt"), "DELETE"], ["/api/files/content", "PUT", { projectId: project, path: "memo.txt", content: "fixture" }],
        ["/api/files/rename", "POST", { projectId: project, from: "memo.txt", to: "moved.txt" }],
        ["/api/files/copy", "POST", { projectId: project, from: "memo.txt", to: "duplicate.txt" }],
        ["/api/files/extract", extract.method, extract.input], [query("/upload", "upload.txt"), "PUT", undefined, Buffer.from("fixture")]
    ];
    const logs = async after => (await expect(call(`/api/logs?source=audit&after=${after}`), 200)).entries;
    const after = Math.max(0, ...(await logs(0)).map(row => row.id));
    const fileAudits = async () => (await logs(after)).filter(row => row.details?.tool?.startsWith("console_files_")).sort((a, b) => a.id - b.id);
    try {
        for (const [token, status] of [[null, 401], [scoped, 403], [admin, 403]]) {
            if (token === admin) process.env.CONSOLE_FILE_MANAGER_ENABLED = "0";
            for (const [route, method, input, bytes] of routes) await expect(call(route, { token, method, input, bytes }), status);
        }
    } finally { process.env.CONSOLE_FILE_MANAGER_ENABLED = "1"; }
    assert.deepEqual(state(root), before);
    assert.deepEqual(state(sibling), untouched);
    assert.deepEqual(await fileAudits(), []);

    const listing = await expect(call(query("", ".", { view: "desktop-listed" })), 200);
    assert.deepEqual(await fileAudits(), [], "folder metadata is not in the file content audit");
    const selected = await expect(call(query("/content", "memo.txt")), 200);
    assert.equal(selected.content, "authorized fixture text");
    await expect(call(query("/content", "missing read fixture.txt")), 404);
    const expected_revision = listing.entries.find(entry => entry.name === "memo.txt").revision;
    const stream = await call(query("/download", "memo.txt", { expected_revision }));
    assert.equal(stream.status, 200);
    assert.equal(await stream.text(), selected.content);
    const openStream = await call(query("/download", "memo.txt"));
    assert.equal(openStream.status, 200);
    assert.equal(await openStream.text(), selected.content);
    await expect(call(query("/download", "missing download fixture.txt")), 404);
    const folder = "fixture folder copy";
    fs.mkdirSync(path.join(root, folder));
    fs.writeFileSync(path.join(root, folder, "record.txt"), fixtureText);
    const zip = await call(query("/download", folder, { archive: "1" }));
    assert.equal(zip.status, 200);
    assert.equal(zip.headers.get("content-type"), "application/zip");
    assert.equal(Buffer.from(await zip.arrayBuffer()).subarray(0, 4).toString("hex"), "504b0304");
    await expect(call("/api/files/extract", extract), 201);
    assert.equal(fs.readFileSync(path.join(root, expanded), "utf8"), fixtureText);
    await expect(call("/api/files/extract", { ...extract, input: { ...extract.input, path: "missing fixture.gz" } }), 404);
    const records = await fileAudits();
    assert.deepEqual(records.map(({ details }) => [details.tool, details.project_id, details.outcome, details.actor]), [
        ["console_files_read", project, "done", "Console admin credential"],
        ["console_files_read", project, "failed", "Console admin credential"],
        ["console_files_download", project, "prepared", "Console admin credential"],
        ["console_files_download", project, "prepared", "Console admin credential"],
        ["console_files_download", project, "failed", "Console admin credential"],
        ["console_files_download", project, "prepared", "Console admin credential"],
        ["console_files_extract", project, "done", "Console admin credential"],
        ["console_files_extract", project, "failed", "Console admin credential"]
    ]);
    const serialized = JSON.stringify(records);
    for (const value of [archive, expanded, fixtureText, root, sibling, scoped, admin, "memo.txt", "missing read fixture.txt", "missing download fixture.txt", "missing fixture.gz", selected.content, expected_revision, folder, "record.txt"]) assert(!serialized.includes(value));
    assert.deepEqual(state(sibling), untouched);
    fs.rmSync(path.join(root, folder), { recursive: true });
    fs.unlinkSync(path.join(root, archive));
    fs.unlinkSync(path.join(root, expanded));
}

module.exports = { checkProjectFileCapabilities };
