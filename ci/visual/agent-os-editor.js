"use strict";

const assert = require("assert/strict");
const path = require("path");

async function checkEditor(context, base, id, otherId, link, out) {
    const editor = await context.newPage();
    try {
        await editor.setViewport({ width: 1280, height: 820, deviceScaleFactor: 1 });
        const writes = [];
        editor.on("request", request => {
            if (request.method() === "PUT" && new URL(request.url()).pathname === "/api/files/content") writes.push(JSON.parse(request.postData()));
        });
        await editor.goto(base + link, { waitUntil: "load" });
        await editor.waitForSelector(".file-editor-modal .files-editor-path");
        const query = new URL(editor.url()).searchParams;
        assert.equal(query.get("project"), id);
        assert.equal(query.has("open"), false);
        assert.equal(query.has("file"), false);
        assert.equal(await editor.$eval(".file-editor-modal .files-editor-path", node => node.textContent), "preview-fixture/sample.txt");
        assert.equal(await editor.$(".file-editor-modal textarea"), null, "opening a file is a view, not a write or an edit");
        assert.deepEqual(writes, []);
        const edit = await editor.waitForFunction(() => [...document.querySelectorAll(".file-editor-modal .files-mode button")].find(node => node.textContent === "Edit"));
        await edit.asElement().click();
        const input = ".file-editor-modal .files-textarea";
        await editor.waitForSelector(input);
        assert.equal(await editor.$eval(input, node => node.value), "Logbook fixture text");
        await editor.focus(input);
        await editor.keyboard.press("End");
        await editor.type(input, " edited safely");
        await editor.waitForFunction(() => document.querySelector(".file-editor-modal .files-editor-path")?.textContent.startsWith("●"));
        if (out) await editor.screenshot({ path: path.join(out, "agent-os-console-editor.png"), captureBeyondViewport: false });
        const save = await editor.waitForFunction(() => [...document.querySelectorAll(".file-editor-modal button")].find(node => node.textContent === "Save" && !node.disabled));
        await save.asElement().click();
        await editor.waitForFunction(() => document.querySelector(".file-editor-modal .files-message")?.textContent === "Saved.");
        assert.equal(writes.length, 1);
        assert.equal(writes[0].projectId, id);
        assert.equal(writes[0].path, "preview-fixture/sample.txt");
        assert.equal(writes[0].content, "Logbook fixture text edited safely");
        assert.ok(Number.isFinite(writes[0].expected_mtime_ms));
        const persisted = await editor.evaluate(async projects => Promise.all(projects.map(async projectId => {
            const query = new URLSearchParams({ projectId, path: "preview-fixture/sample.txt" });
            const result = await fetch(`/api/files/content?${query}`);
            return result.ok ? (await result.json()).content : null;
        })), [id, otherId]);
        assert.deepEqual(persisted, ["Logbook fixture text edited safely", "Calendar fixture text"]);
    } finally { await editor.close(); }
}

module.exports = { checkEditor };
