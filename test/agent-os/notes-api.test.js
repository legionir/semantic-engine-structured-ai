"use strict";

const assert = require("assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { bootApp } = require("../../ci/visual/harness");
const token = "notes-api-admin-test-fixture-long";
const scoped = "notes-api-scoped-test-fixture-long";

async function main() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agent os note café-"));
    process.env.AGENT_OS_DECLARATIVE_CATALOG = dir;
    process.env.AGENT_CONSOLE_TOKENS = JSON.stringify({ [scoped]: { allowedProjects: ["prj-notes"], permissions: ["project:read", "project:write"] } });
    const app = await bootApp(token);
    const call = (credential, body, method = body === undefined ? "GET" : "PUT", media = "application/json") => {
        const headers = credential ? { authorization: `Bearer ${credential}` } : {};
        if (body !== undefined) headers["content-type"] = media;
        return fetch(`${app.base}/api/agent-os/v1/notes`, { method, headers, body: typeof body === "object" ? JSON.stringify(body) : body });
    };
    try {
        assert.equal((await call(token)).status, 404);
        process.env.AGENT_OS_ENABLE_NOTES = "true";
        assert.equal((await call(token)).status, 404, "only the prior literal 1 opts in");
        process.env.AGENT_OS_ENABLE_NOTES = "1";
        assert.equal((await call()).status, 401);
        assert.equal((await call(scoped)).status, 403);
        assert.equal((await call(scoped, { revision: 0, text: "Not authorized" })).status, 403);
        assert.equal(fs.existsSync(path.join(dir, "notes.json")), false);
        const first = await call(token);
        assert.equal(first.status, 200);
        assert.equal(first.headers.get("cache-control"), "no-store");
        assert.deepEqual(await first.json(), { schemaVersion: 1, revision: 0, text: "", updatedAt: null });
        assert.equal((await call(token, "{}", "PUT", "text/plain")).status, 415);
        assert.equal((await call(token, "invalid JSON")).status, 400);
        assert.equal((await call(token, { revision: 0, text: "é".repeat(9000) })).status, 400);
        assert.equal(fs.existsSync(path.join(dir, "notes.json")), false);
        const saved = await call(token, { revision: 0, text: "Hello café\r\nsecond line" });
        assert.equal(saved.status, 200);
        const note = await saved.json();
        assert.equal(note.revision, 1);
        assert.equal(note.text, "Hello café\nsecond line");
        const conflict = await call(token, { revision: 0, text: "Stale draft" });
        assert.equal(conflict.status, 409);
        assert.equal((await conflict.json()).code, "OS_NOTES_CONFLICT");
        const same = await call(token, { revision: 1, text: note.text });
        assert.deepEqual(await same.json(), note);
        assert.deepEqual(await (await call(token)).json(), note);
        assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, "notes.json"), "utf8")), note);
        console.log("1/1 passed");
    } finally {
        await app.close();
        fs.rmSync(dir, { recursive: true, force: true });
    }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
