"use strict";

/*
|--------------------------------------------------------------------------
| Shared feedback components (F0-3 / P7, P8, P10, P11)
|--------------------------------------------------------------------------
|
| The empty state, banner, field and status chip in web/public/ui, run in
| a happy-dom window: their roles, their 44px / 48px targets as classes,
| the banner that cannot be dismissed when it is a danger, the password
| field's Show / Hide, and status words that map to a tone.
|--------------------------------------------------------------------------
*/

const path = require("path");
const assert = require("assert");
const { pathToFileURL } = require("url");
const harness = require("./harness");

const browser = harness.createWindow();
harness.installGlobals(browser);

const ui = name => import(pathToFileURL(path.join(harness.PUBLIC_DIR, "ui", name)).href);
const results = [];

async function test(name, fn) {
    try {
        await fn();
        results.push({ name, ok: true });
        console.log(`  ok   ${name}`);
    } catch (error) {
        results.push({ name, ok: false, error });
        console.log(`  FAIL ${name}\n       ${error.message}`);
    }
}


async function main() {

    console.log("shared feedback components");

    const { emptyState } = await ui("empty-state.js");
    const { banner } = await ui("banner.js");
    const { field } = await ui("field.js");
    const { statusChip, statusTone } = await ui("status-chip.js");

    await test("empty state: title, body and one action button", () => {
        let pressed = 0;
        const box = emptyState({ glyph: "folder", title: "No projects yet", body: "Create one to start.", action: "Retry", onAction: () => pressed++ });
        assert.equal(box.querySelector(".s-empty-title").textContent, "No projects yet");
        assert.equal(box.querySelector(".s-empty-body").textContent, "Create one to start.");
        const button = box.querySelector("button.s-empty-action");
        assert.equal(button.type, "button");
        button.dispatch("click");
        assert.equal(pressed, 1);
        assert.equal(emptyState({ title: "Nothing" }).querySelector("button"), null, "no action, no button");
    });

    await test("banner: danger is an alert with no Dismiss; warn can be dismissed", () => {
        const danger = banner({ tone: "danger", text: "Test mode", onDismiss: () => {} });
        assert.equal(danger.getAttribute("role"), "alert");
        assert.ok(danger.classList.contains("s-banner--danger"));
        assert.equal(danger.querySelector(".s-banner-dismiss"), null);

        let dismissed = 0;
        let acted = 0;
        const host = document.createElement("div");
        const warn = banner({ tone: "warn", text: "Commands are off", action: "Settings", onAction: () => acted++, onDismiss: () => dismissed++ });
        host.append(warn);
        assert.equal(warn.getAttribute("role"), "status");
        warn.querySelector(".s-banner-action").dispatch("click");
        assert.equal(acted, 1);
        warn.querySelector(".s-banner-dismiss").dispatch("click");
        assert.equal(dismissed, 1);
        assert.equal(host.children.length, 0, "Dismiss removes the banner");

        assert.ok(banner({ tone: "nonsense", text: "x" }).classList.contains("s-banner--info"), "an unknown tone reads as info");
    });

    await test("field: label for the input, hint, error announced, password Show / Hide", () => {
        const plain = field({ label: "Name", name: "name", hint: "Letters and digits" });
        const label = plain.element.querySelector("label");
        assert.equal(label.htmlFor, plain.input.id);
        assert.ok(plain.input.classList.contains("s-field-input"));
        const note = plain.element.querySelector(".s-field-note");
        assert.equal(note.textContent, "Letters and digits");
        assert.equal(plain.input.getAttribute("aria-describedby"), note.id);

        plain.setError("Required");
        assert.equal(note.textContent, "Required");
        assert.equal(note.getAttribute("role"), "alert");
        assert.equal(plain.input.getAttribute("aria-invalid"), "true");
        plain.setError(null);
        assert.equal(note.textContent, "Letters and digits", "the hint comes back");
        assert.equal(plain.input.getAttribute("aria-invalid"), "false");

        const secret = field({ label: "Token", name: "token", type: "password" });
        const toggle = secret.element.querySelector(".s-field-toggle");
        assert.equal(secret.input.type, "password");
        toggle.dispatch("click");
        assert.equal(secret.input.type, "text");
        assert.equal(toggle.textContent, "Hide");
        assert.equal(toggle.getAttribute("aria-pressed"), "true");
        toggle.dispatch("click");
        assert.equal(secret.input.type, "password");
        assert.equal(field({ label: "x" }).element.querySelector(".s-field-toggle"), null, "only a password has Show");
    });

    await test("status chip: each state has a tone, an unknown one is neutral", () => {
        assert.equal(statusTone("running"), "accent");
        assert.equal(statusTone("FAILED"), "bad");
        assert.equal(statusTone("degraded"), "warn");
        assert.equal(statusTone("ok"), "ok");
        assert.equal(statusTone("mystery"), "neutral");
        assert.equal(statusTone(null), "neutral");

        const chip = statusChip({ status: "failed", label: "Failed" });
        assert.ok(chip.classList.contains("s-status--bad"));
        assert.equal(chip.dataset.status, "failed");
        assert.equal(chip.textContent, "Failed");
        assert.equal(chip.querySelector(".s-status-dot").getAttribute("aria-hidden"), "true");
    });

    const failed = results.filter(item => !item.ok);
    console.log(`\n${results.length - failed.length}/${results.length} passed`);
    process.exit(failed.length === 0 ? 0 : 1);
}

main();
