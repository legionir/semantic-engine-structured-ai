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

    const selected = await expect(call(query("/content", "memo.txt")), 200);
    assert.equal(selected.content, "authorized fixture text");
    assert.deepEqual(await fileAudits(), [], "an authorized read is intentionally outside the mutation audit");
    await expect(call("/api/files/extract", extract), 201);
    assert.equal(fs.readFileSync(path.join(root, expanded), "utf8"), fixtureText);
    await expect(call("/api/files/extract", { ...extract, input: { ...extract.input, path: "missing fixture.gz" } }), 404);
    const records = await fileAudits();
    assert.deepEqual(records.map(({ details }) => [details.tool, details.project_id, details.outcome, details.actor]), [
        ["console_files_extract", project, "done", "Console admin credential"],
        ["console_files_extract", project, "failed", "Console admin credential"]
    ]);
    const serialized = JSON.stringify(records);
    for (const value of [archive, expanded, fixtureText, root, sibling, scoped, admin, "missing fixture.gz"]) assert(!serialized.includes(value));
    assert.deepEqual(state(sibling), untouched);
    fs.unlinkSync(path.join(root, archive));
    fs.unlinkSync(path.join(root, expanded));
}

module.exports = { checkProjectFileCapabilities };
