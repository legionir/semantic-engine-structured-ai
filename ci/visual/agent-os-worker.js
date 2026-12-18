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

async function seedProjectValidation(root, [first, second]) {
    const input = (id, projectId) => ({ ...manifest, id, scope: { kind: "project", id: projectId } });
    const verified = queue.enqueue(root, input("fixture.logbook-validation", first), { holdForReview: true });
    assert.equal(queue.reviewTask(root, verified, true), true);
    assert.deepEqual(await workOnce(root), { taskId: verified, accepted: true });
    const denied = queue.enqueue(root, input("fixture.logbook-refused", first), { holdForReview: true });
    assert.equal(queue.reviewTask(root, denied, false), true);
    if (second) queue.enqueue(root, input("fixture.calendar-held", second), { holdForReview: true });
}

async function checkProjectValidation(page, first, out) {
    const selector = ".os-window.is-active .os-project-worker-validation";
    await page.click(`${selector} summary`);
    const expect = first ? "fixture.logbook-validation" : "fixture.calendar-held";
    await page.waitForFunction((root, name) => [...document.querySelectorAll(`${root} li`)].some(row => row.textContent.startsWith(name)), {}, selector, expect);
    const entries = await page.$$eval(`${selector} li`, rows => rows.map(row => row.textContent));
    assert.equal(entries.length, first ? 2 : 1);
    if (first) {
        assert.match(entries.find(row => row.startsWith(expect)), /Completed.*Validation checkpoint recorded.*Review approved.*Task ID: [a-f0-9-]{36}.*Latest attempt: attempt-[a-f0-9-]{36}/s);
        assert.match(entries.find(row => row.startsWith("fixture.logbook-refused")), /Canceled.*Review denied.*Task ID: [a-f0-9-]{36}/s);
        assert.doesNotMatch(entries.join(" "), /calendar-held/);
        if (out) {
            await page.click('[aria-label="Maximize Logbook"]');
            await page.$eval(selector, node => node.scrollIntoView({ block: "center" }));
            await page.screenshot({ path: path.join(out, "agent-os-project-worker.png"), captureBeyondViewport: false });
            await page.click('[aria-label="Restore Logbook"]');
        }
    } else assert.match(entries[0], /Blocked.*Review pending/s);
    await page.click(`${selector} summary`);
}

module.exports = { seedValidation, checkValidation, seedProjectValidation, checkProjectValidation };
