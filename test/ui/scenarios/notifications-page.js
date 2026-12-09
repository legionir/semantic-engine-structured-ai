"use strict";

/*
| Console behaviour — the Notifications page (M5-7)
|
| Runs inside ui.test.js after the conversations group (Alpha and Beta are
| registered). The Notify chip opens a page that names the browser's
| permission (and how to allow a blocked one), holds the master switch and
| one switch per kind, kept in localStorage, and sends a test notification.
*/

const assert = require("assert");
const path = require("path");
const { pathToFileURL } = require("url");
const harness = require("../harness");

const tick = () => new Promise(resolve => setTimeout(resolve, 0));


function line(projectId, fields = {}) {

    return {
        project_id: projectId, status: "idle", task: null, background: false,
        pending_approvals: 0, queue_length: 0, queue_paused: false, messages: 0, ...fields
    };
}


function setHidden(hidden) {

    Object.defineProperty(document, "hidden", { value: hidden, configurable: true });
    Object.defineProperty(document, "visibilityState", { value: hidden ? "hidden" : "visible", configurable: true });
}


module.exports = async function NotificationsPage({ test, console_ }) {

    const { state } = await import(pathToFileURL(path.join(harness.PUBLIC_DIR, "app", "store.js")).href);

    const notices = [];
    class FakeNotification {
        constructor(title, options) { this.title = title; this.options = options; notices.push(this); }
        close() {}
    }
    FakeNotification.permission = "default";
    FakeNotification.requestPermission = async () => { FakeNotification.permission = "granted"; return "granted"; };
    const original = window.Notification;
    window.Notification = FakeNotification;

    const chip = () => document.getElementById("notificationsButton");
    const page = () => document.querySelector(".notify-page");
    const close = async () => { [...document.querySelectorAll(".modal-close")].pop()?.dispatch("click"); await tick(); };
    const open = async () => { chip().dispatch("click"); await tick(); };
    const kindSwitch = id => document.querySelector(`.notify-row[data-kind="${id}"] .notify-kind`);

    try {

        await test("the Notify chip opens the page; a blocked browser gets the site-settings guide", async () => {

            FakeNotification.permission = "denied";
            await open();
            assert.ok(page(), "the Notifications page opens");
            assert.match(document.getElementById("notifyPermission").textContent, /Blocked/);
            assert.match(document.getElementById("notifyPermission").textContent, /site settings/);
            assert.equal(document.querySelector(".notify-master").getAttribute("aria-checked"), "false");
            assert.equal(kindSwitch("approval").disabled, true, "kinds wait on the master switch");
            await close();

            FakeNotification.permission = "default";
            await open();
            assert.match(document.getElementById("notifyPermission").textContent, /Not asked yet/);
            await close();
        });

        await test("turning on asks once; the kinds persist and a switched-off kind stays quiet", async () => {

            await open();
            document.querySelector(".notify-master").dispatch("click");
            await tick();
            await tick();
            assert.equal(FakeNotification.permission, "granted");
            assert.match(document.getElementById("notifyPermission").textContent, /Allowed/);
            assert.equal(console_.storage["structured-ai.notifications"], "on");
            assert.equal(chip().textContent, "Notify · on");

            assert.equal(kindSwitch("approval").getAttribute("aria-checked"), "true", "every kind starts on");
            kindSwitch("approval").dispatch("click");
            await tick();
            assert.equal(kindSwitch("approval").getAttribute("aria-checked"), "false");
            assert.deepEqual(JSON.parse(console_.storage["structured-ai.notifications.kinds"]), { finished: true, approval: false, error: true });
            await close();

            console_.send({ type: "conversations", conversations: [line(null), line("prj-a", { status: "running", messages: 1 }), line("prj-b", { status: "running", messages: 1 })] });
            await tick();
            setHidden(true);
            try {
                notices.length = 0;
                console_.send({ type: "conversations", conversations: [line(null), line("prj-a", { status: "running", messages: 1, pending_approvals: 1 }), line("prj-b", { status: "failed", messages: 1 })] });
                await tick();
                assert.deepEqual(notices.map(notice => notice.title), ["Beta failed"], "the approval is off, the failure still notifies");
            } finally {
                setHidden(false);
            }
            assert.equal(state.notifyKinds.approval, false);
        });

        await test("Send a test notification shows one even while the page is visible", async () => {

            notices.length = 0;
            await open();
            document.querySelector(".notify-test").dispatch("click");
            await tick();
            await tick();
            assert.equal(notices.length, 1);
            assert.equal(notices[0].options.tag, "structured-ai-test");
            assert.ok([...document.querySelectorAll(".s-toast-text")].some(node => /Test notification sent/.test(node.textContent)));

            /* leave the console as the conversations group found it */
            kindSwitch("approval").dispatch("click");
            await tick();
            document.querySelector(".notify-master").dispatch("click");
            await tick();
            await close();
            assert.equal(chip().textContent, "Notify · off");
        });

        await test("a browser without notifications says so and disables the switch and the test", async () => {

            window.Notification = undefined;
            await open();
            assert.match(document.getElementById("notifyPermission").textContent, /Not available/);
            assert.equal(document.querySelector(".notify-master").disabled, true);
            assert.equal(document.querySelector(".notify-test").disabled, true);
            await close();
        });

    } finally {
        window.Notification = original;
    }
};
