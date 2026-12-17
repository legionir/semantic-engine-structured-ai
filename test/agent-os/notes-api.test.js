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
        assert.equal((await call(undefined, { revision: 0, text: "Not authorized" })).status, 401);
        for (const body of [undefined, { revision: 0, text: "Not authorized" }]) {
            const forbidden = await call(scoped, body);
            assert.equal(forbidden.status, 403);
            assert.deepEqual(await forbidden.json(), { schemaVersion: 1, code: "OS_NOTES_FORBIDDEN", error: "An admin console session is required." });
        }
        assert.equal(fs.existsSync(path.join(dir, "notes.json")), false);
        const first = await call(token);
        assert.equal(first.status, 200);
        assert.equal(first.headers.get("cache-control"), "no-store");
        assert.deepEqual(await first.json(), { schemaVersion: 1, revision: 0, text: "", updatedAt: null });
        for (const [request, status, code] of [
            [() => call(token, "{}", "PUT", "text/plain"), 415, "OS_NOTES_UNSUPPORTED_MEDIA"],
            [() => call(token, "invalid JSON"), 400, "OS_NOTES_INVALID"],
            [() => call(token, { revision: 0, text: "é".repeat(9000) }), 400, "OS_NOTES_INVALID"],
            [() => call(token, { revision: 0, text: "a".repeat(103_000) }), 413, "OS_NOTES_TOO_LARGE"]
        ]) {
            const response = await request();
            assert.equal(response.status, status);
            const error = await response.json();
            assert.deepEqual(Object.keys(error).sort(), ["code", "error", "schemaVersion"]);
            assert.equal(error.schemaVersion, 1);
            assert.equal(error.code, code);
        }
        assert.equal(fs.existsSync(path.join(dir, "notes.json")), false);
        const submission = { revision: 0, text: "Hello café\r\nsecond line" };
        const saved = await call(token, submission);
        assert.equal(saved.status, 200);
        const note = await saved.json();
        assert.equal(note.revision, 1);
        assert.equal(note.text, "Hello café\nsecond line");
        const stateFile = path.join(dir, "notes.json");
        const bytes = fs.readFileSync(stateFile);
        const duplicate = await call(token, submission);
        assert.equal(duplicate.status, 409);
        assert.equal((await duplicate.json()).code, "OS_NOTES_CONFLICT");
        const conflict = await call(token, { revision: 0, text: "Stale draft" });
        assert.equal(conflict.status, 409);
        assert.equal((await conflict.json()).code, "OS_NOTES_CONFLICT");
        const same = await call(token, { revision: 1, text: note.text });
        assert.deepEqual(await same.json(), note);
        assert.deepEqual(await (await call(token)).json(), note);
        assert.deepEqual(fs.readFileSync(stateFile), bytes);
        assert.deepEqual(JSON.parse(bytes), note);
        console.log("1/1 passed");
    } finally {
        await app.close();
        fs.rmSync(dir, { recursive: true, force: true });
    }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
