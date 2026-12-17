"use strict";

const assert = require("assert/strict");
const path = require("path");
const queue = require("../../agent/os/TaskStore");
const { workOnce } = require("../../agent/os/TaskRunner");
const manifest = require("../../docs/agent-os/example-card.json");

async function seedValidation(root) {
    const tracked = queue.enqueue(root, { ...manifest, id: "fixture.validation-complete" });
    assert.deepEqual(await workOnce(root), { taskId: tracked, accepted: true });
    queue.enqueue(root, { ...manifest, id: "fixture.validation-review" }, { holdForReview: true });
}

async function checkValidation(page, out) {
    await page.click(".os-validation > summary");
    await page.waitForFunction(() => document.querySelector(".os-validation [role='status']")?.textContent.includes("1 completed"));
    const done = await page.waitForFunction(() => [...document.querySelectorAll(".os-validation li summary")].find(node => node.textContent === "Completed: fixture.validation-complete"));
    await done.asElement().click();
    assert.match(await page.$eval(".os-validation li details[open]", node => node.textContent), /Validation checkpoint recorded\..*Worker sample: .*RSS after validation/s);
    assert.equal(await page.$$eval(".os-validation li", rows => rows.length), 2);
    if (out) {
        await page.click('[aria-label="Maximize System"]');
        await page.$eval(".os-system-details:not(.os-validation)", node => { node.open = false; });
        await page.$eval(".os-validation", node => { node.closest(".os-pane").scrollTop = 0; });
        await page.screenshot({ path: path.join(out, "agent-os-worker.png"), captureBeyondViewport: false });
    }
}

module.exports = { seedValidation, checkValidation };
