"use strict";

const assert = require("assert/strict");
const fs = require("node:fs");
const path = require("path");

async function checkEditor(context, base, id, otherId, link, out, limited) {
    const editor = await context.newPage();
    try {
        await editor.setViewport({ width: 1280, height: 820, deviceScaleFactor: 1 });
        await editor.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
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
        assert.match(writes[0].expected_edit_revision, /^[a-f0-9]{64}$/);
        const persisted = await editor.evaluate(async projects => Promise.all(projects.map(async projectId => {
            const query = new URLSearchParams({ projectId, path: "preview-fixture/sample.txt" });
            const result = await fetch(`/api/files/content?${query}`);
            return result.ok ? (await result.json()).content : null;
        })), [id, otherId]);
        assert.deepEqual(persisted, ["Logbook fixture text edited safely", "Calendar fixture text"]);
        await checkTextFormat(editor, base, id, otherId, limited, out);
    } finally { await editor.close(); }
}

async function checkTextFormat(page, base, id, otherId, limited, out) {
    const root = path.resolve(process.env.PROJECTS_ROOT, "sample-0", "files", "preview-fixture");
    const bom = "\uFEFF";
    const first = "سلام، café 🙂";
    const label = "new line";
    const encoded = path.join(root, "encoding.txt");
    fs.writeFileSync(encoded, `${bom}${first}\r\n${label}\r\n`);
    const invalid = Buffer.from([0x41, 0xe9, 0x42]);
    fs.writeFileSync(path.join(root, "unknown-encoding.txt"), invalid);
    const mixed = "One\r\nTwo\nThree\r";
    fs.writeFileSync(path.join(root, "mixed-ending.txt"), mixed);

    // The old untagged route keeps its legacy payload; strict reads avoid
    // turning bytes the editor cannot decode into replacement characters.
    const content = (name, strict) => page.evaluate(async ({ projectId, name, strict }) => {
        const query = new URLSearchParams({ projectId, path: `preview-fixture/${name}` });
        if (strict) query.set("encoding", "utf8-strict");
        const response = await fetch(`/api/files/content?${query}`);
        return { status: response.status, ...(await response.json()) };
    }, { projectId: id, name, strict });
    const legacy = await content("unknown-encoding.txt", false);
    assert.equal(legacy.status, 200);
    assert.equal(legacy.content, "A\uFFFDB");
    const strict = await content("unknown-encoding.txt", true);
    assert.equal(strict.status, 200);
    assert.equal(strict.content, null);
    assert.equal(strict.unsupported_encoding, true);
    const denied = await fetch(`${base}/api/files/content`, { method: "PUT", headers: {
        authorization: `Bearer ${limited}`, "content-type": "application/json"
    }, body: JSON.stringify({ projectId: otherId, path: "preview-fixture/sample.txt", content: "Scoped fixture must not save" }) });
    assert.equal(denied.status, 403);

    const modal = ".file-editor-modal";
    const input = `${modal} .files-textarea`;
    const note = `${modal} .files-editor-path`;
    const button = async (selector, text) => (await page.waitForFunction((sel, label) =>
        [...document.querySelectorAll(`${sel} button`)].find(node => node.textContent === label && !node.disabled), {}, selector, text)).asElement().click();
    async function open(name) {
        const query = new URLSearchParams({ project: id, open: "project-text", file: `preview-fixture/${name}` });
        await page.goto(`${base}/console?${query}`, { waitUntil: "load" });
        await page.waitForSelector(note);
    }
    await open("unknown-encoding.txt");
    assert.match(await page.$eval(`${modal} .files-editor`, node => node.textContent), /not valid UTF-8/);
    assert.equal(await page.$(`${modal} .files-mode`), null);
    assert.deepEqual(fs.readFileSync(path.join(root, "unknown-encoding.txt")), invalid);
    await open("mixed-ending.txt");
    assert.match(await page.$eval(`${modal} .files-editor`, node => node.textContent), /mixed line endings/);
    assert.equal(await page.$(`${modal} .files-mode`), null);
    assert.equal(fs.readFileSync(path.join(root, "mixed-ending.txt"), "utf8"), mixed);
    await open("encoding.txt");
    await button(modal, "Edit");
    assert.equal(await page.$eval(input, node => node.value), `${first}\n${label}\n`);
    await page.$eval(input, (node, replaced) => {
        node.value = replaced;
        node.dispatchEvent(new Event("input", { bubbles: true }));
    }, `${first}\nchanged safely\n`);
    await page.waitForFunction(sel => document.querySelector(sel)?.textContent.startsWith("●"), {}, note);
    await page.click(`${modal} .modal-close`);
    await button(".confirm-modal", "Cancel");
    assert.match(await page.$eval(input, node => node.value), /changed safely/);

    const disk = `${bom}disk update\r\n<sample>Plain text, not markup</sample>\r\n${"Another line in the disk copy.\r\n".repeat(72)}`;
    fs.writeFileSync(encoded, disk);
    const advanced = new Date(Date.now() + 4000);
    fs.utimesSync(encoded, advanced, advanced);
    await button(modal, "Save");
    await page.waitForFunction(() => document.querySelector(".confirm-modal")?.textContent.includes("changed on disk"));
    const preview = ".confirm-modal .files-editor-conflict-review";
    assert.deepEqual(await page.$$eval(`${preview} pre`, nodes => nodes.map(node => node.textContent)), [disk.slice(0, 2048), `${bom}${first}\r\nchanged safely\r\n`]);
    assert.match(await page.$eval(preview, node => node.innerText), /Only the start is shown.*entire file/);
    assert.equal(await page.$(`${preview} sample`), null, "The reviewed file remains plain text, never markup");
    await page.waitForFunction(() => getComputedStyle(document.querySelector(".confirm-modal")).opacity === "1");
    if (out) await page.screenshot({ path: path.join(out, "agent-os-editor-confirm-review.png"), captureBeyondViewport: false });
    await page.setViewport({ width: 360, height: 740, deviceScaleFactor: 1 });
    assert.equal(await page.$eval(preview, node => node.scrollWidth <= node.clientWidth), true);
    assert.equal(await page.$eval(".confirm-modal", node => node.scrollWidth <= node.clientWidth), true);
    if (out) await page.screenshot({ path: path.join(out, "agent-os-editor-confirm-review-phone.png"), captureBeyondViewport: false });
    await page.setViewport({ width: 1280, height: 820, deviceScaleFactor: 1 });
    await button(".confirm-modal", "Cancel");
    await page.waitForFunction(sel => document.querySelector(`${sel} [role=alert]`)?.textContent.startsWith("Not saved:"), {}, modal);
    assert.equal(fs.readFileSync(encoded, "utf8"), disk);
    assert.equal(await page.$eval(input, node => node.value), `${first}\nchanged safely\n`);
    if (out) await page.screenshot({ path: path.join(out, "agent-os-editor-kept-draft.png"), captureBeyondViewport: false });
    await button(modal, "Save");
    await page.waitForSelector(".confirm-modal", { visible: true });
    const intervened = `${bom}next update\r\n`;
    const replacement = `${encoded}.fixture-next`;
    fs.writeFileSync(replacement, intervened, { flag: "wx" });
    fs.renameSync(replacement, encoded);
    await button(".confirm-modal", "Overwrite");
    await page.waitForFunction(sel => document.querySelector(`${sel} [role=alert]`)?.textContent.includes("opened file changed on disk"), {}, modal);
    assert.equal(fs.readFileSync(encoded, "utf8"), intervened);
    assert.equal(await page.$eval(input, node => node.value), `${first}\nchanged safely\n`);
    if (out) await page.screenshot({ path: path.join(out, "agent-os-editor-second-conflict.png"), captureBeyondViewport: false });
    await button(modal, "Save");
    await button(".confirm-modal", "Overwrite");
    await page.waitForFunction(sel => document.querySelector(`${sel} .files-message`)?.textContent === "Saved.", {}, modal);
    assert.deepEqual(fs.readFileSync(encoded), Buffer.from(`${bom}${first}\r\nchanged safely\r\n`, "utf8"));
}

module.exports = { checkEditor };
