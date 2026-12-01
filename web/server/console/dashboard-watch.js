"use strict";

/*
|--------------------------------------------------------------------------
| Dashboard live reload
|--------------------------------------------------------------------------
|
| Tells every open home page that the widgets changed, so a widget the
| agent (or anyone) adds, edits or deletes appears without a reload or a
| server restart. Two signals feed it: WidgetStore's own change listener
| (onChange: saves through the API or the agent's tools) and a watch on the widget
| folder (a file edited by hand). Bursts are folded into one message.
*/

const fs = require("fs");
const { SseHub } = require("../SseHub");
const WidgetStore = require("../../../agent/dashboard/WidgetStore");

/* a burst of file events becomes one message */
const TIMING = Object.freeze({ debounceMs: 250 });


module.exports = function createDashboardWatch() {

    const hub = new SseHub();
    let watcher = null;
    let timer = null;
    let closed = false;

    function notify() {

        if (closed || timer) return;

        timer = setTimeout(() => {
            timer = null;
            hub.broadcast({ type: "dashboard:changed", at: new Date().toISOString() });
        }, TIMING.debounceMs);

        timer.unref?.();
    }

    const stopListening = WidgetStore.onChange(notify);

    /* the folder is created (and seeded) by the first list() */
    async function ensureWatcher() {

        if (watcher || closed) return;

        try {
            const { dir } = await WidgetStore.list();
            if (watcher || closed) return;
            watcher = fs.watch(dir, { persistent: false }, notify);
            watcher.on("error", () => {
                watcher?.close();
                watcher = null;
            });
        } catch (error) {
            /* no watch (an unusual file system): saves still notify */
            require("../../../agent/runtime/LogStore").logs.warn("dashboard", `the widget folder cannot be watched; saves still notify: ${error && error.message}`); /* plan D9 */
        }
    }

    function attach(req, res) {

        hub.attach(req, res, { res }, { type: "hello" });
        ensureWatcher();
    }

    function close() {

        closed = true;
        stopListening();
        if (timer) clearTimeout(timer);
        watcher?.close();
        watcher = null;
        hub.close();
    }

    return { attach, notify, close };
};
