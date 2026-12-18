"use strict";

/*
| Console behaviour — the Logs, Terminal, Files, Processes and Preview dialogs
|
| Runs last inside ui.test.js. The three dialogs talk to their own routes
| (with query strings), so this group answers those from a small scripted
| server and hands every other request to the console's usual stub.
| xterm.js is replaced by a fake that records what it is given.
*/

const assert = require("assert");
const path = require("path");
const { pathToFileURL } = require("url");
const { waitFor } = require("../../helpers/wait-for");


const settle = async (rounds = 6) => {
    for (let index = 0; index < rounds; index++) await new Promise(resolve => setTimeout(resolve, 0));
};


function scriptedServer(fallback) {

    const calls = [];
    const routes = [];

    const fetch = async (url, options = {}) => {
        const method = (options.method || "GET").toUpperCase();
        const route = routes.find(item => item.method === method && item.match(url));
        if (!route) return fallback(url, options);
        const body = typeof options.body === "string" ? JSON.parse(options.body) : null;
        calls.push({ method, url, body });
        const answer = await route.answer({ url, body, raw: options.body, headers: options.headers || {}, query: new URL(url, "http://console").searchParams });
        const status = answer && answer.__status ? answer.__status : 200;
        const payload = answer && answer.__status ? answer.body : answer;
        return { ok: status >= 200 && status < 300, status, json: async () => payload };
    };

    const on = (method, pattern, answer) => {
        const match = typeof pattern === "string" ? url => url.split("?")[0] === pattern : url => pattern.test(url);
        routes.unshift({ method, match, answer });
    };

    return { fetch, on, calls };
}


function fakeXterm() {

    const made = [];

    class Terminal {
        constructor(options) {
            this.options = options;
            this.cols = 80;
            this.rows = 24;
            this.text = "";
            this.resets = 0;
            this.addons = [];
            this.listeners = { data: [], resize: [] };
            made.push(this);
        }
        loadAddon(addon) { this.addons.push(addon); }
        open(host) {
            this.host = host;
            const screen = host.ownerDocument.createElement("div");
            screen.className = "xterm";
            host.append(screen);
        }
        onData(fn) { this.listeners.data.push(fn); }
        onResize(fn) { this.listeners.resize.push(fn); }
        write(text) { this.text += text; }
        reset() { this.resets++; this.text = ""; }
        focus() { this.focused = true; }
        scrollLines(lines) { this.scrolledLines = (this.scrolledLines || 0) + lines; }
        resize(cols, rows) { this.cols = cols; this.rows = rows; }
        dispose() { this.disposed = true; }
        type(text) { this.listeners.data.forEach(fn => fn(text)); }
    }

    class FitAddon {
        fit() { this.fitted = (this.fitted || 0) + 1; }
        proposeDimensions() { return { cols: 90, rows: 30 }; }
    }

    return { made, load: async () => ({ Terminal, FitAddon }) };
}


module.exports = async function OperatorTools({ test, backdrops, console_ }) {

    const app = file => import(pathToFileURL(path.join(__dirname, "..", "..", "..", "web", "public", "app", file)).href);
    const { logsInternals, installPanelErrorReporting } = await app("logs-controller.js");
    const { setTerminalLoader } = await app("terminal-controller.js");
    const { state } = await app("store.js");

    const server = scriptedServer(global.fetch);
    global.fetch = server.fetch;
    const dialog = kind => document.querySelector(`.modal.${kind}-modal`);
    const close = kind => dialog(kind)?.querySelector(".modal-close").dispatch("click");
    const deliver = (stream, event) => stream.onmessage({ data: JSON.stringify(event) });

    let logEntries = [
        { id: 1, at: "2026-11-25T10:00:00.000Z", level: "info", source: "run", message: "Run started: hi" },
        { id: 2, at: "2026-11-25T10:00:01.000Z", level: "error", source: "ai", message: "AI request failed: HTTP 401 from api.example (gpt)", details: { status: 401, model: "gpt", provider: "api.example", response: "{\"error\":\"bad key ****\"}" } },
        { id: 3, at: "2026-11-25T10:00:02.000Z", level: "warn", source: "ai", message: "Retrying AI request in 600 ms (attempt 1/3)" }
    ];
    const summary = () => ({ counts: { debug: 0, info: 1, warn: 1, error: 1 }, sources: ["ai", "run"], total: logEntries.length, generation: "opaque genesis", last_id: logEntries.at(-1)?.id || 0, file: "/data/logs/structured-ai.jsonl" });
    server.on("GET", "/api/logs", ({ query }) => {
        const after = Number(query.get("after")) || 0;
        const level = query.get("level");
        return { entries: logEntries.filter(entry => entry.id > after && (!level || entry.level === level)), summary: summary() };
    });

    await test("the Logs dialog lists entries newest first, filters them and expands an AI failure", async () => {
        document.getElementById("logsButton").dispatch("click");
        await settle();
        const modal = dialog("logs");
        assert.ok(modal, "the dialog opened");
        assert.match(modal.querySelector(".modal-subtitle").textContent, /1 error/);
        const messages = () => [...modal.querySelectorAll(".log-entry .log-message")].map(node => node.textContent);
        assert.deepEqual(messages(), ["Retrying AI request in 600 ms (attempt 1/3)", "AI request failed: HTTP 401 from api.example (gpt)", "Run started: hi"]);
        assert.match(modal.querySelector(".logs-file").textContent, /structured-ai\.jsonl/);
        const toolbar = modal.querySelector(".logs-toolbar");
        assert.equal(toolbar.querySelectorAll("[role='radiogroup']").length, 2, "level and source chips");
        assert.ok(toolbar.querySelector(".logs-search"));
        assert.equal(toolbar.querySelector(".logs-actions"), null, "actions moved to modal footer");
        const foot = modal.querySelector(".modal-foot");
        assert.ok([...foot.querySelectorAll("button")].find(button => button.textContent === "Refresh"));
        const more = foot.querySelector("details.logs-overflow");
        assert.ok(more, "Download and Clear sit in the overflow menu");
        assert.ok(more.querySelector('a[href="/api/logs/download"]'));
        assert.ok(more.querySelector("button.logs-clear"));

        /* M5-4: summary counts, each a shortcut to its level */
        const counts = Object.fromEntries([...modal.querySelectorAll(".logs-count")].map(node =>
            [node.dataset.level, node.querySelector(".logs-count-value").textContent]));
        assert.deepEqual(counts, { error: "1", warn: "1", info: "1", debug: "3" });
        modal.querySelector(".logs-count[data-level='error']").dispatch("click");
        assert.deepEqual(messages(), ["AI request failed: HTTP 401 from api.example (gpt)"]);
        assert.equal(modal.querySelector(".logs-levels [aria-checked='true']").dataset.value, "error", "the level chip follows");

        const chip = (group, value) => modal.querySelector(`.${group} [data-value='${value}']`);
        chip("logs-levels", "debug").dispatch("click");
        assert.equal(messages().length, 3);
        chip("logs-sources", "run").dispatch("click");
        assert.deepEqual(messages(), ["Run started: hi"]);
        chip("logs-sources", "").dispatch("click");

        /* two lines: the meta line, then the message */
        const first = modal.querySelector(".log-entry .log-entry-head");
        assert.ok(first.querySelector(".log-entry-meta .log-level"));
        assert.equal(first.lastElementChild.className, "log-message");

        const search = modal.querySelector(".logs-search");
        search.value = "retrying";
        search.dispatch("input");
        assert.equal(messages().length, 1);
        search.value = "";
        search.dispatch("input");

        const failure = [...modal.querySelectorAll(".log-entry")].find(row => row.classList.contains("level-error"));
        assert.match(failure.querySelector(".log-facts").textContent, /HTTP 401/);
        failure.querySelector(".log-entry-head").dispatch("click");
        assert.match(modal.querySelector(".log-response pre").textContent, /bad key/);
        assert.match(modal.querySelector(".log-details").textContent, /"provider": "api.example"/);
    });

    await test("a live entry arrives through the log stream, and Clear empties the list with Undo (M5-4)", async () => {
        const modal = dialog("logs");
        const stream = console_.streams.at(-1);
        assert.equal(stream.closed, false);
        logEntries = [...logEntries, { id: 4, at: "2026-11-25T10:00:03.000Z", level: "error", source: "tool", message: "Tool write_file failed: EACCES" }];
        deliver(stream, { type: "snapshot", summary: summary() });
        deliver(stream, { type: "entry", entry: logEntries.at(-1) });
        assert.equal(modal.querySelector(".log-entry .log-message").textContent, "Tool write_file failed: EACCES");

        server.on("DELETE", "/api/logs", ({ query }) => {
            assert.equal(query.get("through"), "4");
            assert.equal(query.get("generation"), "opaque genesis");
            return { ok: true, through: 4, summary: { ...summary(), total: 1, last_id: 5 } };
        });
        const deletes = () => server.calls.filter(call => call.method === "DELETE" && new URL(call.url, "http://test.invalid").pathname === "/api/logs").length;
        const clear = modal.querySelector(".modal-foot .logs-clear");

        /* M5-4: no confirmation; the list empties and a toast offers Undo */
        state.logs.undoMs = 150;
        clear.dispatch("click");
        /* the toast is inserted synchronously: assert it before settle(), so a
           slow runner cannot let the short Undo window expire first (Windows) */
        const toast = [...document.querySelectorAll(".s-toast")].find(node => /Log cleared/.test(node.textContent));
        assert.ok(toast, "a toast offers Undo");
        await settle();
        assert.equal(document.querySelector(".modal.confirm-modal"), null, "no confirmation dialog");
        assert.equal(modal.querySelectorAll(".log-entry").length, 0, "the entries leave at once");
        toast.querySelector(".s-toast-action").dispatch("click");
        await settle();
        assert.equal(modal.querySelectorAll(".log-entry").length, 4, "Undo brings them back");
        await new Promise(resolve => setTimeout(resolve, 180));
        assert.equal(deletes(), 0, "an undone Clear never reaches the server");

        clear.dispatch("click");
        const future = { id: 5, at: "2026-11-25T10:00:04.000Z", level: "info", source: "run", message: "New after click" };
        deliver(stream, { type: "entry", entry: future });
        assert.match(modal.querySelector(".log-message").textContent, /New after click/);
        await waitFor(() => deletes() === 1, { label: "the DELETE after the Undo window" });
        await settle();
        assert.equal(modal.querySelectorAll(".log-entry").length, 1);
        deliver(stream, { type: "cleared", through: 4, summary: { ...summary(), total: 1, last_id: 5 } });
        assert.match(modal.querySelector(".log-message").textContent, /New after click/);
        state.logs.undoMs = 6000;

        close("logs");
        assert.equal(stream.closed, true, "closing the dialog closes its stream");
        assert.equal(state.logsModal, null);
    });

    await test("the header badge counts new errors while the dialog is closed and stops for a scoped token", async () => {
        const badge = document.getElementById("logsBadge");
        state.logs.badgePrimed = true;
        logEntries = [...logEntries, { id: 6, at: "2026-11-25T10:01:00.000Z", level: "error", source: "ai", message: "AI request gave up" }];
        await logsInternals.pollBadge();
        await settle();
        assert.deepEqual([badge.hidden, badge.textContent], [false, "1"]);

        document.getElementById("logsButton").dispatch("click");
        await settle();
        assert.equal(badge.hidden, true, "opening the dialog marks everything seen");
        close("logs");

        server.on("GET", "/api/logs", () => ({ __status: 403, body: { error: "forbidden" } }));
        await logsInternals.pollBadge();
        const before = server.calls.length;
        await logsInternals.pollBadge();
        assert.equal(server.calls.length, before, "no more polling once the log is forbidden");
    });

    await test("a confirmed log generation replacement does not accept an old clear result", async () => {
        const id = 1;
        const newEntry = { id, at: "2026-11-25T10:02:00.000Z", level: "info", source: "run", message: "Log after service restart" };
        let finish;
        server.on("DELETE", "/api/logs", () => new Promise(resolve => { finish = resolve; }));
        state.logs.undoMs = 15;
        try {
            server.on("GET", "/api/logs", () => ({ entries: logEntries, summary: summary() }));
            document.getElementById("logsButton").dispatch("click");
            await waitFor(() => dialog("logs")?.querySelector(".logs-clear") && state.logs.live === false, { label: "log actions" });
            await settle();
            const stream = console_.streams.at(-1);
            const oldGeneration = state.logs.generation;
            assert.ok(oldGeneration);
            dialog("logs").querySelector(".logs-clear").dispatch("click");
            await waitFor(() => typeof finish === "function", { label: "previous-generation clear request" });
            const nextSummary = { counts: { debug: 0, info: 1, warn: 0, error: 0 }, sources: ["run"], total: 1, last_id: id, generation: "new-store" };
            server.on("GET", "/api/logs", () => ({ entries: [newEntry], summary: nextSummary }));
            deliver(stream, { type: "snapshot", summary: nextSummary });
            await waitFor(() => dialog("logs")?.textContent.includes(newEntry.message), { label: "fresh generation with smaller IDs" });
            finish({ ok: true, through: 6, summary: { ...nextSummary, last_id: 6, generation: oldGeneration } });
            await settle();
            assert.equal(state.logs.generation, "new-store");
            assert.match(dialog("logs").querySelector(".log-message").textContent, /Log after service restart/);
        } finally {
            finish?.({});
            state.logs.undoMs = 6000;
            close("logs");
        }
    });

    await test("panel errors are reported once each, and opaque cross-origin errors are skipped", async () => {
        const target = new window.EventTarget();
        server.on("POST", "/api/logs", () => ({ __status: 201, body: { id: 9 } }));
        const remove = installPanelErrorReporting(target);
        const error = new Error("render exploded");
        const fire = init => target.dispatchEvent(Object.assign(new window.Event("error"), init));
        fire({ message: "render exploded", error, filename: "/app/x.js", lineno: 4 });
        fire({ message: "render exploded", error, filename: "/app/x.js", lineno: 4 });
        fire({ message: "Script error." });
        target.dispatchEvent(Object.assign(new window.Event("unhandledrejection"), { reason: new Error("promise lost") }));
        await settle();
        remove();
        const reports = server.calls.filter(call => call.method === "POST" && call.url === "/api/logs").map(call => call.body.message);
        assert.deepEqual(reports, ["Console: render exploded", "Console: promise lost"]);
    });

    const xterm = fakeXterm();
    setTerminalLoader(xterm.load);
    let terminals = [];
    let nextId = 1;
    server.on("GET", "/api/terminal", () => ({ enabled: true, mode: "pty", shell: "/opt/shells/bash", cwd: "/work", max_sessions: 2, sessions: terminals }));
    const terminalBodies = [];
    server.on("POST", "/api/terminal", ({ body }) => {
        terminalBodies.push(body);
        const session = { id: `t${nextId++}`, pid: 100 + nextId, shell: "/opt/shells/bash", cwd: "/work", mode: "pty", cols: body.cols, rows: body.rows, exited: null };
        terminals = [...terminals, session];
        return { __status: 201, body: { session } };
    });
    server.on("POST", /^\/api\/terminal\/t\d+\/(input|resize)$/, () => ({ ok: true }));
    server.on("DELETE", /^\/api\/terminal\/t\d+$/, ({ url }) => {
        terminals = terminals.filter(session => !url.endsWith(`/${session.id}`));
        return { ok: true };
    });

    await test("the Terminal dialog opens a shell, replays its stream and sends keystrokes in order", async () => {
        document.getElementById("terminalButton").dispatch("click");
        await settle(10);
        const modal = dialog("terminal");
        assert.ok(modal);
        assert.equal(terminals.length, 1, "no live shell existed, so one was opened");
        assert.equal(terminalBodies.at(-1).projectId, undefined, "no project chosen: the shell opens in the default project");
        const term = xterm.made.at(-1);
        assert.ok(modal.querySelector(".terminal-host .terminal-screen .xterm"), "xterm drew inside zero-padding terminal-screen");
        assert.equal(term.focused, true);
        assert.equal(term.options.scrollSensitivity, 3);
        assert.ok(term.options.theme.scrollbarSliderBackground);

        const screenNode = modal.querySelector(".terminal-screen");
        screenNode.dispatchEvent(Object.assign(new window.Event("touchstart", { bubbles: true }), { touches: [{ clientY: 100 }] }));
        screenNode.dispatchEvent(Object.assign(new window.Event("touchmove", { bubbles: true, cancelable: true }), { touches: [{ clientY: 160 }] }));
        screenNode.dispatchEvent(Object.assign(new window.Event("touchend", { bubbles: true }), { touches: [] }));
        assert.ok(term.scrolledLines < 0, "dragging down scrolls up into scrollback history");

        const stream = console_.streams.at(-1);
        deliver(stream, { type: "snapshot", session: terminals[0], data: "$ previous\r\n" });
        deliver(stream, { type: "output", data: "$ " });
        assert.equal(term.text, "$ previous\r\n$ ");
        assert.match(modal.querySelector(".modal-head .terminal-status").textContent, /connected/);
        assert.equal(modal.querySelector(".terminal-toolbar .terminal-status"), null, "status moved from toolbar body into modal header");

        term.type("l");
        term.type("s\r");
        await new Promise(resolve => setTimeout(resolve, 30));
        await settle();
        const inputs = server.calls.filter(call => call.url.endsWith("/input")).map(call => call.body.data);
        assert.deepEqual(inputs, ["ls\r"], "batched into one request");

        const escape = new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true });
        modal.querySelector(".terminal-host .xterm").dispatchEvent(escape);
        assert.ok(dialog("terminal"), "Escape goes to the shell, not to the dialog");

        deliver(stream, { type: "exit", code: 0, signal: null });
        assert.match(term.text, /process exited with code 0/);
        assert.match(modal.querySelector(".terminal-tab-select").textContent, /exited/);
    });

    await test("tabs open, switch and close; closing the dialog only detaches", async () => {
        const modal = dialog("terminal");
        modal.querySelector(".terminal-new").dispatch("click");
        await settle(10);
        assert.equal(terminals.length, 2);
        assert.equal(modal.querySelectorAll(".terminal-tab").length, 2);
        assert.equal(modal.querySelector(".terminal-new").disabled, false, "the exited shell does not count");

        const first = xterm.made.at(-2);
        assert.equal(first.disposed, true, "the previous screen was released");
        modal.querySelectorAll(".terminal-tab-close")[0].dispatch("click");
        await settle(10);
        assert.deepEqual(terminals.map(session => session.id), ["t2"]);
        assert.equal(modal.querySelectorAll(".terminal-tab").length, 1);

        const stream = console_.streams.at(-1);
        close("terminal");
        assert.equal(stream.closed, true);
        assert.equal(xterm.made.at(-1).disposed, true);
        assert.equal(terminals.length, 1, "the shell keeps running on the server");
        assert.equal(backdrops().length, 0);
    });

    await test("the key row sends what a phone keyboard lacks; Ctrl and Alt modify the next key once", async () => {
        document.getElementById("terminalButton").dispatch("click");
        await settle(10);
        const modal = dialog("terminal");
        const key = id => modal.querySelector(`.terminal-keys [data-key="${id}"]`);
        assert.ok(key("ctrl-c"), "the row sits in the dialog");
        assert.equal(key("ctrl-c").disabled, true, "nothing to send to before the stream connects");

        const term = xterm.made.at(-1);
        deliver(console_.streams.at(-1), { type: "snapshot", session: terminals.at(-1), data: "$ " });
        await settle();
        assert.equal(key("ctrl-c").disabled, false);

        const press = new window.Event("pointerdown", { bubbles: true, cancelable: true });
        key("ctrl-c").dispatchEvent(press);
        assert.equal(press.defaultPrevented, true, "a tap keeps the focus (and the phone keyboard) in the terminal");

        const before = server.calls.filter(call => call.url.endsWith("/input")).length;
        const sent = async () => {
            await new Promise(resolve => setTimeout(resolve, 30));
            await settle();
            return server.calls.filter(call => call.url.endsWith("/input")).slice(before).map(call => call.body.data).join("");
        };

        key("ctrl-c").dispatch("click");
        assert.equal(await sent(), "\x03");

        key("ctrl").dispatch("click");
        await settle();
        assert.equal(key("ctrl").getAttribute("aria-pressed"), "true");
        assert.ok(key("ctrl").classList.contains("armed"));
        term.type("d");
        await settle();
        assert.equal(key("ctrl").getAttribute("aria-pressed"), "false", "Ctrl is spent on one key");
        term.type("d");
        assert.equal(await sent(), "\x03\x04d");

        key("alt").dispatch("click");
        key("left").dispatch("click");
        term.modes = { applicationCursorKeysMode: true };
        key("up").dispatch("click");
        key("tab").dispatch("click");
        assert.equal(await sent(), "\x03\x04d\x1b\x1b[D\x1bOA\t", "Alt prefixes ESC; arrows follow the cursor-key mode");
        close("terminal");
    });

    await test("the terminal's font, size, wrap and full screen are set from its head and remembered", async () => {
        localStorage.removeItem("structured-ai.terminal-style");
        state.terminal = null;
        document.getElementById("terminalButton").dispatch("click");
        await settle(10);
        const modal = dialog("terminal");
        const term = xterm.made.at(-1);
        assert.match(term.options.fontFamily, /^"Terminal JetBrains Mono"/, "JetBrains Mono by default");
        assert.equal(term.options.fontSize, 13);
        assert.equal(term.options.cursorStyle, "block");

        const tool = name => modal.querySelector(`.modal-head .terminal-tool-${name}`);
        assert.ok(tool("style") && tool("wrap") && tool("full"), "Aa, Wrap and Full screen sit in the head");
        assert.equal(tool("wrap").getAttribute("aria-pressed"), "true");

        tool("style").dispatch("click");
        await settle();
        const panel = modal.querySelector(".terminal-style-panel");
        assert.ok(panel, "Aa opens the font and size panel");
        assert.match(panel.querySelector(".terminal-size-value").textContent, /13 \(auto\)/);
        const font = panel.querySelector('select[data-field="font"]');
        font.value = "system";
        font.dispatch("change");
        await settle(5);
        modal.querySelector('.terminal-size-step[data-step="1"]').dispatch("click");
        await settle(5);
        assert.match(term.options.fontFamily, /^ui-monospace/, "the open screen changes font");
        assert.equal(term.options.fontSize, 14);
        assert.deepEqual(JSON.parse(localStorage.getItem("structured-ai.terminal-style")), { font: "system", size: 14, lineHeight: 1, cursor: "block", wrap: true });

        tool("wrap").dispatch("click");
        await settle(5);
        assert.equal(term.cols, 250, "without wrapping a line is 250 columns wide");
        assert.equal(term.rows, 29, "one row is left for the sideways scrollbar");
        assert.ok(modal.querySelector(".terminal-host").classList.contains("no-wrap"));
        tool("wrap").dispatch("click");
        await settle(5);
        assert.equal(modal.querySelector(".terminal-host").classList.contains("no-wrap"), false);

        tool("full").dispatch("click");
        await settle();
        assert.ok(modal.classList.contains("terminal-fullpage"), "full screen fills the window");
        assert.equal(tool("full").getAttribute("aria-label"), "Leave full screen");
        tool("full").dispatch("click");
        await settle();
        assert.equal(modal.classList.contains("terminal-fullpage"), false);

        modal.querySelector(".terminal-style-reset").dispatch("click");
        await settle(5);
        assert.equal(term.options.fontSize, 13);
        close("terminal");
        localStorage.removeItem("structured-ai.terminal-style");
        state.terminal = null;
    });

    await test("a disabled terminal shows the server's reason", async () => {
        server.on("GET", "/api/terminal", () => ({ __status: 403, body: { error: "The system terminal is disabled (CONSOLE_TERMINAL_ENABLED=false)." } }));
        document.getElementById("terminalButton").dispatch("click");
        await settle(10);
        assert.match(dialog("terminal").textContent, /CONSOLE_TERMINAL_ENABLED=false/);
        close("terminal");
    });

    const disk = { "README.md": { content: "# Demo\n", mtime_ms: 1000 } };
    server.on("GET", "/api/files", ({ query }) => ({
        root: "/work",
        path: query.get("path") || ".",
        parent: null,
        truncated: false,
        entries: [
            { name: "src", path: "src", type: "directory", size: null, mtime_ms: 1 },
            ...Object.keys(disk).map(name => ({ name, path: name, type: "file", size: disk[name].content.length, mtime_ms: disk[name].mtime_ms }))
        ]
    }));
    const editorRevision = stamp => stamp.toString(16).padStart(64, "0");
    server.on("GET", "/api/files/content", ({ query }) => {
        const file = disk[query.get("path")];
        return file ? { name: query.get("path"), path: query.get("path"), type: "file", size: file.content.length, mtime_ms: file.mtime_ms, binary: false, too_large: false, content: file.content, editRevision: editorRevision(file.mtime_ms) } : { __status: 404, body: { error: "Not found" } };
    });
    server.on("PUT", "/api/files/content", ({ body }) => {
        const file = disk[body.path];
        if (body.expected_edit_revision !== editorRevision(file.mtime_ms)) return { __status: 409,
            body: { error: "changed", current_mtime_ms: file.mtime_ms, currentEditRevision: editorRevision(file.mtime_ms), currentTextExcerpt: { text: file.content, truncated: false } } };
        disk[body.path] = { content: body.content, mtime_ms: file.mtime_ms + 1 };
        return { entry: { name: body.path, path: body.path, type: "file", size: body.content.length, mtime_ms: file.mtime_ms + 1, editRevision: editorRevision(file.mtime_ms + 1) } };
    });

    await test("the Files dialog opens a file in a separate editor modal, edits and saves it with Ctrl+S, and resolves a conflict", async () => {
        document.getElementById("filesButton").dispatch("click");
        await settle(10);
        const modal = dialog("files");
        const open = name => [...modal.querySelectorAll(".file-entry-open")].find(button => button.querySelector(".file-name").textContent === name);
        assert.deepEqual([...modal.querySelectorAll(".file-name")].map(node => node.textContent), ["src", "README.md"]);
        assert.equal(modal.querySelector(".files-textarea"), null, "file browser modal no longer renders inline editor");

        open("README.md").dispatch("click");
        await settle(10);
        const editorModal = dialog("file-editor");
        assert.ok(editorModal, "opening a file opens the separate file editor modal");
        assert.equal(modal.isConnected, true, "the Files modal stays open underneath");
        assert.ok(editorModal.querySelector(".modal-foot .files-editor-actions"), "editor actions live in the modal footer");
        assert.equal(editorModal.querySelector(".modal-body .files-editor-actions"), null, "no editor actions in modal body");
        assert.ok(editorModal.querySelector(".files-editor-head .files-editor-path"));
        assert.ok(editorModal.querySelector(".files-editor-head .files-editor-meta"));

        /* a file is read first: line numbers, Copy path and Add to message */
        assert.equal(editorModal.querySelector(".files-textarea"), null, "a file opens to be read, not edited");
        assert.equal(editorModal.querySelector(".code-view .code-text").textContent, "# Demo\n");
        assert.equal(editorModal.querySelector(".code-view .code-gutter").textContent, "1", "one numbered line");
        assert.equal(editorModal.querySelector(".lang-pill").textContent, "MD");
        const viewFooter = [...editorModal.querySelectorAll(".files-editor-actions button")].map(button => button.textContent);
        assert.deepEqual(viewFooter, ["Copy path", "Reload", "@"], "one row: Add to message is the @ icon");
        assert.equal(editorModal.querySelector(".files-ask").getAttribute("aria-label"), "Add to message");

        const modeButton = label => [...editorModal.querySelectorAll('.files-mode [role="radio"]')].find(button => button.textContent === label);
        modeButton("Edit").dispatch("click");
        await settle(10);
        assert.equal(modeButton("Edit").getAttribute("aria-checked"), "true");
        const editor = editorModal.querySelector(".files-textarea");
        assert.equal(editor.value, "# Demo\n");

        editor.value = "# Demo\nmore\n";
        editor.dispatch("input");
        assert.match(editorModal.querySelector(".files-editor-path").textContent, /●/, "unsaved changes are marked");
        editor.dispatchEvent(new window.KeyboardEvent("keydown", { key: "s", ctrlKey: true, bubbles: true, cancelable: true }));
        await settle(10);
        assert.equal(disk["README.md"].content, "# Demo\nmore\n");
        assert.match(editorModal.querySelector(".files-message").textContent, /Saved/);

        disk["README.md"].mtime_ms = 5000;
        const editor2 = editorModal.querySelector(".files-textarea");
        editor2.value = "mine\n";
        editor2.dispatch("input");
        const saveButton = () => [...editorModal.querySelectorAll(".files-editor-actions button")].find(button => button.textContent === "Save");
        saveButton().dispatch("click");
        await settle(10);
        const cancelOverwrite = document.querySelector(".modal.confirm-modal");
        assert.ok(cancelOverwrite, "conflict opened a confirmation modal");
        assert.deepEqual([...cancelOverwrite.querySelectorAll("pre")].map(node => node.textContent), ["# Demo\nmore\n", "mine\n"]);
        [...cancelOverwrite.querySelectorAll(".modal-foot button")].find(button => button.textContent === "Cancel").dispatch("click");
        await settle(10);
        assert.match(editorModal.querySelector(".files-editor .files-error").textContent, /changed on disk/);
        assert.equal(disk["README.md"].content, "# Demo\nmore\n", "declined: the newer file is kept");

        saveButton().dispatch("click");
        await settle(10);
        const confirmOverwrite = document.querySelector(".modal.confirm-modal");
        assert.ok(confirmOverwrite);
        [...confirmOverwrite.querySelectorAll(".modal-foot button")].find(button => button.textContent === "Overwrite").dispatch("click");
        await settle(10);
        assert.equal(disk["README.md"].content, "mine\n", "confirmed: overwritten");
        const puts = server.calls.filter(call => call.method === "PUT");
        assert.equal(puts.at(-1).body.expected_mtime_ms, undefined, "the editor uses exact revisions, not the previous mtime-only format");
        assert.equal(puts.at(-1).body.expected_edit_revision, editorRevision(5000));

        const footerButtons = [...editorModal.querySelectorAll(".files-editor-actions button, .files-editor-actions a")];
        assert.equal(footerButtons.find(button => button.textContent === "Close"), undefined, "Close button was removed from footer");
        assert.equal(footerButtons.at(-1)?.textContent, "Save", "Save is the first button from the right");

        editorModal.querySelector(".modal-close").dispatch("click");
        await settle(10);
        assert.equal(dialog("file-editor"), null, "editor modal closed");
        assert.equal(dialog("files"), modal, "Files browser modal remains open");

        /* @ on a row puts the path into the message being written */
        const task = document.getElementById("task");
        task.value = "explain";
        modal.querySelector('button[aria-label="Add README.md to the message"]').dispatch("click");
        await settle(10);
        assert.equal(task.value, "explain @README.md ", "the path is added after the words, spaced");
        assert.match(modal.querySelector(".files-notice").textContent, /Added @README\.md/);
        assert.equal(dialog("files"), modal, "the row's @ keeps Files open for another file");

        /* Add to message in the file dialog goes back to the message */
        open("README.md").dispatch("click");
        await settle(10);
        [...dialog("file-editor").querySelectorAll(".files-editor-actions button")].find(button => button.getAttribute("aria-label") === "Add to message").dispatch("click");
        await settle(10);
        assert.equal(task.value, "explain @README.md @README.md ");
        assert.equal(dialog("file-editor"), null, "the file dialog closed");
        assert.equal(dialog("files"), null, "and Files too: the message is in front again");
        task.value = "";
        task.dispatch("input");

        document.getElementById("filesButton").dispatch("click");
        await settle(10);
        const reopened = dialog("files");

        assert.match(reopened.querySelector(".file-group-head").textContent, /Folders\s*1/, "folders and files under their own headings");

        /* the header carries the root, path and size, without a Switch button */
        const head = reopened.querySelector(".modal-head .modal-title .modal-head-extra");
        assert.match(head.querySelector(".files-head-meta").textContent, /default · .+ · 2 entries/);
        assert.equal(reopened.querySelector(".files-root-switch"), null);

        /* a row has @ and ⋯; rename, delete and the absolute path are in ⋯ */
        const row = reopened.querySelector('button[aria-label="More actions for README.md"]').closest(".file-entry");
        assert.deepEqual([...row.querySelectorAll(".file-entry-actions button")].map(button => button.textContent), ["@", "⋯"]);
        const menuFor = async name => {
            /* a previous entry menu may still be animating closed (the sheet
               slides out over ~160ms while settle() only yields milliseconds):
               dismiss it and wait for its removal, so the query below cannot
               return the stale sheet instead of the one just opened */
            for (;;) {
                const stale = document.querySelector(".s-sheet.entry-menu-sheet");
                if (!stale) break;
                const backdrop = stale.closest(".s-sheet-backdrop") || document.querySelector(".s-sheet-backdrop");
                backdrop.dispatch("click");
                await waitFor(() => !stale.isConnected, { label: "the previous entry menu to close" });
            }
            reopened.querySelector(`button[aria-label="More actions for ${name}"]`).dispatch("click");
            await waitFor(() => document.querySelector(".s-sheet.entry-menu-sheet"), { label: "the entry menu to open" });
            return document.querySelector(".s-sheet.entry-menu-sheet");
        };
        let menu = await menuFor("src");
        assert.deepEqual([...menu.querySelectorAll(".entry-menu-action")].map(button => button.textContent),
            ["Rename…", "Move…", "Copy…", "Download as ZIP", "Copy absolute path", "Delete folder"]);
        let copiedText = null;
        const realClipboard = Object.getOwnPropertyDescriptor(window.navigator, "clipboard");
        Object.defineProperty(window.navigator, "clipboard", { value: { writeText: async text => { copiedText = text; } }, configurable: true });
        try {
            [...menu.querySelectorAll(".entry-menu-action")].find(button => button.textContent === "Copy absolute path").dispatch("click");
            await waitFor(() => copiedText !== null, { label: "the closed menu to copy the path" });
        } finally {
            if (realClipboard) Object.defineProperty(window.navigator, "clipboard", realClipboard);
            else delete window.navigator.clipboard;
        }
        const listedRoot = reopened.querySelector(".files-head-meta").textContent.split(" · ")[1];
        assert.equal(listedRoot, "/work");
        assert.equal(copiedText, "/work/src", "the root plus the folder's path");
        assert.match(reopened.querySelector(".files-notice").textContent, /Copied .*\/src/);

        /* Download as ZIP on a folder: an anchor the browser downloads, no navigation */
        menu = await menuFor("src");
        const Anchor = document.createElement("a").constructor;
        const realClick = Object.getOwnPropertyDescriptor(Anchor.prototype, "click");
        let downloaded = null;
        Anchor.prototype.click = function () { downloaded = this.href; };
        try {
            [...menu.querySelectorAll(".entry-menu-action")].find(button => button.textContent === "Download as ZIP").dispatch("click");
            await waitFor(() => downloaded !== null, { label: "the closed menu to request the folder ZIP" });
        } finally {
            if (realClick) Object.defineProperty(Anchor.prototype, "click", realClick);
            else delete Anchor.prototype.click;
        }
        assert.match(downloaded || "", /\/api\/files\/download\?path=src&archive=1/, "the folder's zip url");
        const { absolutePath } = await import(pathToFileURL(path.join(__dirname, "..", "..", "..", "web", "public", "app", "files-transfer.js")).href);
        assert.equal(absolutePath("C:\\work", "src/a.js"), "C:\\work\\src\\a.js", "a Windows root gives a Windows path");
        assert.equal(absolutePath("/work/", "."), "/work/");

        menu = await menuFor("README.md");
        assert.equal(menu.querySelector(".entry-menu-action.danger").textContent, "Delete file", "Delete is last and marked");
        [...menu.querySelectorAll(".entry-menu-action")].find(button => button.textContent === "Rename…").dispatch("click");
        await waitFor(() => document.querySelector(".modal.prompt-modal .modal-prompt-input"), { label: "the closed menu to open the rename prompt" });
        const promptModal = document.querySelector(".modal.prompt-modal");
        assert.ok(promptModal?.querySelector(".modal-prompt-input"), "Rename modal renders styled prompt input");
        [...promptModal.querySelectorAll(".modal-foot button")].find(button => button.textContent === "Cancel").dispatch("click");
        await settle(10);

        close("files");
        assert.equal(backdrops().length, 0);
        /* the README entry menu is still animating closed after Rename was
           dismissed: wait for its removal so the next scenario file starts
           with no sheet behind it (a leaked sheet backdrop fails the Agents
           panel count and cascades through items 39/40/personas) */
        await waitFor(() => document.querySelectorAll(".s-sheet-backdrop").length === 0, { label: "the entry menu sheet to close" });
    });

    const replaceFixtureId = "ba".repeat(32);
    server.on("PUT", "/api/files/upload", ({ query, raw, headers }) => {
        const name = query.get("path");
        if (disk[name] && query.get("overwrite") !== "1") return { __status: 409, body: { error: `Already exists: ${name}`, exists: true, uploadRevision: replaceFixtureId } };
        if (raw && raw.tooBig) return { __status: 413, body: { error: "The upload is larger than CONSOLE_FILE_UPLOAD_MAX_BYTES (1024 bytes)." } };
        const created = !disk[name];
        disk[name] = { content: raw.text, mtime_ms: 7000, uploadedAs: headers["content-type"] };
        return { __status: created ? 201 : 200, body: { entry: { name, path: name, type: "file", size: raw.size, mtime_ms: 7000, created } } };
    });

    await test("the Files dialog uploads picked or dropped files into the current folder, asking before it replaces one", async () => {
        document.getElementById("filesButton").dispatch("click");
        await settle(10);
        const modal = dialog("files");
        const uploadButton = modal.querySelector(".files-toolbar .files-upload-button");
        const input = modal.querySelector(".files-toolbar input.files-upload-input");
        assert.ok(uploadButton, "Upload sits in the Files toolbar");
        assert.equal(uploadButton.textContent.trim(), "⇪ Upload");
        /* the actions are the dialog's footer; the filter is fixed under the root */
        const toolbar = modal.querySelector(".files-toolbar");
        assert.ok(toolbar.closest(".modal-foot"), "New file, New folder, Upload, ZIP and Refresh are the footer");
        assert.equal(modal.querySelector(".modal-body .files-toolbar"), null);
        assert.deepEqual([...toolbar.querySelectorAll("button")].map(button => button.textContent.trim()), ["+ File", "+ Folder", "⇪ Upload", "⇩ ZIP", "↻ Refresh"]);
        assert.ok(modal.querySelector(".modal-body .files-filter"), "the filter is fixed at the top of the body");
        assert.ok(modal.querySelector(".modal-head .files-head-meta"), "the workspace is in the header");
        assert.ok(input && input.hidden && input.multiple, "a hidden multi-file picker backs the button");
        let picked = 0;
        input.click = () => { picked++; };
        uploadButton.dispatch("click");
        assert.equal(picked, 1, "the button opens the file picker");

        const file = (name, text, extra = {}) => ({ name, size: text.length, text, ...extra });
        Object.defineProperty(input, "files", { value: [file("logo.png", "PNGDATA"), file("README.md", "replaced readme")], configurable: true });
        input.dispatch("change");
        await settle(10);
        const confirmReplace = document.querySelector(".modal.confirm-modal");
        assert.ok(confirmReplace, "a name that exists asks first");
        assert.match(confirmReplace.textContent, /README\.md already exists/);
        [...confirmReplace.querySelectorAll(".modal-foot button")].find(button => button.textContent === "Replace").dispatch("click");
        await settle(10);
        assert.equal(disk["logo.png"].content, "PNGDATA", "the raw file is the request body");
        assert.equal(disk["logo.png"].uploadedAs, "application/octet-stream");
        assert.equal(disk["README.md"].content, "replaced readme", "confirmed: replaced");
        const uploads = server.calls.filter(call => call.url.startsWith("/api/files/upload"));
        assert.deepEqual(uploads.map(call => new URL(call.url, "http://x").searchParams.get("overwrite")), [null, null, "1"], "overwrite=1 only after the confirmation");
        assert.equal(new URL(uploads[2].url, "http://x").searchParams.get("expected_upload_revision"), replaceFixtureId);
        assert.match(modal.querySelector(".files-upload-status").textContent, /Uploaded 2 of 2/);
        assert.ok([...modal.querySelectorAll(".file-name")].some(node => node.textContent === "logo.png"), "the listing is re-read after the upload");

        /* drag and drop onto the directory pane */
        const browser = modal.querySelector(".files-browser");
        const drag = (type, files = []) => {
            const event = new window.Event(type, { bubbles: true, cancelable: true });
            Object.defineProperty(event, "dataTransfer", { value: { types: ["Files"], files, dropEffect: "none" } });
            browser.dispatchEvent(event);
            return event;
        };
        assert.equal(drag("dragenter").defaultPrevented, true, "dragging files over the pane accepts the drop");
        await settle(4);
        assert.ok(modal.querySelector(".files-browser").classList.contains("drop-target"), "the pane is highlighted while dragging");
        assert.match(modal.querySelector(".files-drop-hint").textContent, /Drop to upload into root/);
        drag("drop", [file("notes.txt", "dropped"), file("huge.bin", "x", { tooBig: true })]);
        await settle(10);
        assert.equal(modal.querySelector(".files-browser").classList.contains("drop-target"), false);
        assert.equal(disk["notes.txt"].content, "dropped", "a dropped file is uploaded");
        assert.equal(disk["huge.bin"], undefined);
        const status = modal.querySelector(".files-upload-status");
        assert.ok(status.classList.contains("has-failures"));
        assert.match(status.textContent, /Uploaded 1 of 2 · failed: huge\.bin/);
        assert.match(modal.querySelector(".files-error").textContent, /huge\.bin: .*CONSOLE_FILE_UPLOAD_MAX_BYTES/);

        close("files");
        assert.equal(backdrops().length, 0);
    });

    let processes = [
        { id: "process_2", pid: 4242, command: "npm run dev", cwd: "/work/site", project_id: "prj-site", status: "running", interactive: false, accepts_input: true, started_at: Date.now() - 125000, exit_code: null, signal: null },
        { id: "process_3", pid: 4250, command: "node repl.js", cwd: "/work", project_id: null, status: "running", interactive: true, accepts_input: true, started_at: Date.now() - 5000, exit_code: null, signal: null },
        { id: "process_1", pid: 4100, command: "npm test", cwd: "/work", project_id: null, status: "exited", interactive: false, accepts_input: false, started_at: Date.now() - 600000, finished_at: Date.now() - 590000, exit_code: 1, signal: null }
    ];
    server.on("GET", "/api/system/processes", () => ({ processes }));
    server.on("POST", /^\/api\/system\/processes\/process_\d+\/input$/, ({ body }) => ({ ok: true, bytes: body.data.length }));
    server.on("POST", /^\/api\/system\/processes\/process_\d+\/signal$/, ({ url, body }) => {
        const id = url.split("/")[4];
        if (body.signal === "SIGTERM") processes = processes.map(item => item.id === id ? { ...item, status: "exited", signal: "SIGTERM", accepts_input: false } : item);
        return { ok: true, id, status: "signalled", signal: body.signal };
    });

    await test("the Processes dialog lists the agent's background programs and streams the chosen one's output", async () => {
        document.getElementById("processesButton").dispatch("click");
        await settle(10);
        const modal = dialog("processes");
        assert.ok(modal, "the dialog opened");
        const rows = [...modal.querySelectorAll(".process-row")];
        assert.deepEqual(rows.map(row => row.dataset.processId), ["process_2", "process_3", "process_1"], "running first, then finished");
        assert.deepEqual([...modal.querySelectorAll(".process-group")].map(node => node.textContent), ["Running (2)", "Finished (1)"]);
        assert.match(rows[0].querySelector(".process-meta").textContent, /process_2 · pid 4242 · prj-site · running 2 min/);
        assert.match(rows[2].querySelector(".process-meta").textContent, /exited 1/);
        assert.ok(rows[0].classList.contains("active"), "the first running one is chosen");

        const term = xterm.made.at(-1);
        const stream = console_.streams.at(-1);
        assert.match(console_.sourceUrl(), /\/api\/system\/processes\/process_2\/stream$/);
        deliver(stream, { type: "snapshot", process: processes[0], chunks: [{ stream: "stdout", text: "ready on :5173\n" }, { stream: "stderr", text: "warn: x\n" }] });
        deliver(stream, { type: "output", stream: "stdout", data: "GET /\n" });
        assert.equal(term.text, "ready on :5173\n\x1b[31mwarn: x\n\x1b[0mGET /\n", "stderr of a pipe process is red");
        assert.equal(term.options.convertEol, true, "a pipe's \\n becomes a new line");
        assert.match(modal.querySelector(".process-head .process-command").textContent, /npm run dev/);
        assert.match(modal.querySelector(".process-head").textContent, /connected/);
    });

    await test("a line typed below is sent with Enter; Ctrl+C and Kill signal the process", async () => {
        const modal = dialog("processes");
        const term = xterm.made.at(-1);
        const field = modal.querySelector(".process-input-field");
        field.value = "rs";
        field.dispatch("input");
        modal.querySelector(".process-input").dispatch("submit");
        await settle();
        const inputs = server.calls.filter(call => call.url.endsWith("/process_2/input"));
        assert.deepEqual(inputs.map(call => call.body), [{ data: "rs", line: true }]);
        assert.match(term.text, /› rs/, "a pipe does not echo: the sent line is shown");

        term.type("x");
        await new Promise(resolve => setTimeout(resolve, 30));
        assert.equal(server.calls.filter(call => call.url.endsWith("/process_2/input")).length, 1, "keystrokes do not reach a pipe process");

        modal.querySelector(".process-interrupt").dispatch("click");
        await settle();
        assert.deepEqual(server.calls.filter(call => call.url.endsWith("/process_2/signal")).map(call => call.body.signal), ["SIGINT"]);

        modal.querySelector(".process-kill").dispatch("click");
        await settle();
        const confirm = document.querySelector(".modal.confirm-modal");
        assert.ok(confirm, "Kill asks first");
        [...confirm.querySelectorAll(".modal-foot button")].find(button => button.textContent === "Kill").dispatch("click");
        await settle(10);
        assert.deepEqual(server.calls.filter(call => call.url.endsWith("/process_2/signal")).map(call => call.body.signal), ["SIGINT", "SIGTERM"]);

        deliver(console_.streams.at(-1), { type: "exit", process: { ...processes[0] } });
        assert.match(term.text, /process killed by SIGTERM/);
        assert.equal(modal.querySelector(".process-kill").disabled, true, "nothing left to kill");
        assert.equal(modal.querySelector(".process-input"), null, "no input for a stopped process");
    });

    await test("a PTY process takes keystrokes typed into its output; closing the dialog closes the stream", async () => {
        const modal = dialog("processes");
        modal.querySelector('.process-row[data-process-id="process_3"]').dispatch("click");
        await settle(10);
        const term = xterm.made.at(-1);
        const stream = console_.streams.at(-1);
        assert.equal(xterm.made.at(-2).disposed, true, "the previous screen was released");
        deliver(stream, { type: "snapshot", process: processes[1], chunks: [{ stream: "stdout", text: "> " }] });
        assert.equal(term.options.convertEol, false);
        term.type("1+1\r");
        await new Promise(resolve => setTimeout(resolve, 30));
        await settle();
        assert.deepEqual(server.calls.filter(call => call.url.endsWith("/process_3/input")).map(call => call.body), [{ data: "1+1\r" }]);

        close("processes");
        assert.equal(stream.closed, true);
        assert.equal(term.disposed, true);
        assert.equal(backdrops().length, 0);
    });

    await test("plan U4: logs, a terminal and processes open together hold at most two streams; the dialog on top owns the side one", async () => {
        const live = () => console_.streams.filter(stream => !stream.closed);
        server.on("GET", "/api/terminal", () => ({ enabled: true, mode: "pty", shell: "/opt/shells/bash", cwd: "/work", max_sessions: 2, sessions: terminals }));
        document.getElementById("logsButton").dispatch("click");
        await settle(10);
        document.getElementById("terminalButton").dispatch("click");
        await settle(10);
        document.getElementById("processesButton").dispatch("click");
        await settle(10);
        assert.ok(dialog("logs") && dialog("terminal") && dialog("processes"), "three dialogs are open");
        assert.ok(live().length <= 2, `open streams: ${live().map(stream => stream.url).join(", ")}`);
        assert.match(live().at(-1).url, /\/api\/system\/processes\/process_\d+\/stream/, "the newest dialog streams");

        close("processes");
        await settle(10);
        assert.ok(live().length <= 2);
        assert.match(live().at(-1).url, /\/api\/terminal\/t\d+\/stream/, "the terminal takes its stream up again");
        close("terminal");
        await settle(10);
        assert.match(live().at(-1).url, /\/api\/logs\/stream/);

        /* a hidden tab lets go of both; showing it again takes them up */
        const { pathToFileURL } = require("url");
        const sides = await import(pathToFileURL(require("path").join(require("../harness").PUBLIC_DIR, "app", "side-streams.js")).href);
        const store = await import(pathToFileURL(require("path").join(require("../harness").PUBLIC_DIR, "app", "store.js")).href);
        sides.sideStreamOptions.hiddenGraceMs = 0;
        store.state.hiddenStreamGraceMs = 0;
        const setHidden = value => {
            Object.defineProperty(document, "hidden", { configurable: true, get: () => value });
            document.dispatchEvent(new window.Event("visibilitychange"));
        };
        setHidden(true);
        await new Promise(resolve => setTimeout(resolve, 5));
        assert.equal(live().length, 0, "a hidden tab holds no stream");
        setHidden(false);
        await settle(10);
        assert.deepEqual(live().map(stream => stream.url.split("?")[0]).sort(), ["/api/events", "/api/logs/stream"]);
        sides.sideStreamOptions.hiddenGraceMs = 60000;
        delete store.state.hiddenStreamGraceMs;

        close("logs");
        await settle(10);
        assert.equal(live().length, 1, "only the console's event stream is left");
        assert.equal(backdrops().length, 0);
        server.on("GET", "/api/terminal", () => ({ __status: 403, body: { error: "The system terminal is disabled (CONSOLE_TERMINAL_ENABLED=false)." } }));
    });

    /* ------------------------------------------------------------ Preview */

    let tunnels = [];
    const overview = () => ({
        path: true,
        subdomain: { domain: "preview.example.com", example: "<port>.preview.example.com" },
        public_links: false,
        provider: "cloudflared",
        providers: ["cloudflared", "ngrok"],
        ports_setting: "1024-65535",
        detected: true,
        ports: [
            { port: 5173, addresses: ["::1"], allowed: true, reason: null },
            { port: 7791, addresses: ["0.0.0.0"], allowed: false, reason: "port 7791 is the console itself" }
        ],
        tunnels
    });
    server.on("GET", "/api/preview", () => overview());
    server.on("POST", "/api/preview/links", ({ body }) => ({ url: `https://${body.port}.preview.example.com/__preview/auth?ticket=t1`, public_url: `https://${body.port}.preview.example.com/` }));
    server.on("POST", "/api/preview/tunnels", ({ body }) => {
        tunnels = [{ id: "a1b2c3d4e5f6", port: body.port, provider: body.provider, status: "running", url: "https://quiet-river.trycloudflare.com", error: null, output: [] }];
        return { __status: 202, body: { tunnel: tunnels[0] } };
    });
    server.on("DELETE", "/api/preview/tunnels/a1b2c3d4e5f6", () => {
        tunnels = [];
        return { stopped: "a1b2c3d4e5f6" };
    });
    server.on("POST", "/api/preview/request", ({ body }) => ({
        status: 201, status_text: "Created", duration_ms: 12, size: 15, truncated: false, binary: false,
        headers: [{ name: "content-type", value: "application/json" }],
        body: JSON.stringify({ echo: body.path })
    }));

    await test("the Preview dialog lists the ports with their ways in; the rest are named in one line", async () => {
        document.getElementById("previewButton").dispatch("click");
        await settle(10);
        const modal = dialog("preview");
        assert.ok(modal, "the dialog opened");
        assert.deepEqual([...modal.querySelectorAll(".mcp-tab")].map(tab => tab.textContent), ["Ports", "API test"]);
        assert.deepEqual([...modal.querySelectorAll(".preview-mode b")].map(node => node.textContent), ["Path", "Subdomain", "Links"]);
        const rows = [...modal.querySelectorAll(".preview-port")];
        assert.deepEqual(rows.map(row => row.querySelector(".preview-port-number").textContent), [":5173"], "only ports that can be opened get a row");
        assert.deepEqual([...rows[0].querySelectorAll(".preview-port-actions button")].map(button => button.textContent), ["Open", "Subdomain", "Tunnel", "Test API"]);
        const refused = modal.querySelector(".preview-refused");
        assert.match(refused.textContent, /Not openable: :7791/);
        assert.match(refused.getAttribute("title"), /the console itself/);
    });

    await test("Open uses the path; Subdomain opens the one-time link in a tab opened inside the click", async () => {
        const opened = [];
        const original = window.open;
        window.open = (url, target, features) => {
            const tab = { url, features, location: { href: "" }, opener: "console", close() { this.closed = true; } };
            opened.push(tab);
            return tab;
        };
        try {
            const modal = dialog("preview");
            const buttons = () => [...modal.querySelector(".preview-port").querySelectorAll(".preview-port-actions button")];
            buttons()[0].dispatch("click");
            assert.deepEqual([opened[0].url, opened[0].features], ["/preview/5173/", "noopener"]);

            buttons()[1].dispatch("click");
            assert.equal(opened[1].url, "", "the tab exists before the link does");
            await settle(10);
            assert.equal(opened[1].location.href, "https://5173.preview.example.com/__preview/auth?ticket=t1");
            assert.equal(opened[1].opener, null);
        } finally {
            window.open = original;
        }
    });

    await test("a tunnel is started with the chosen provider, shows its address, and stops", async () => {
        const modal = dialog("preview");
        const ngrok = [...modal.querySelectorAll(".preview-provider .segment")].find(button => button.textContent === "ngrok");
        ngrok.dispatch("click");
        await settle();
        [...modal.querySelectorAll(".preview-port-actions button")].find(button => button.textContent === "Tunnel").dispatch("click");
        await settle(10);
        assert.deepEqual(server.calls.filter(call => call.url === "/api/preview/tunnels").map(call => call.body), [{ port: 5173, provider: "ngrok" }]);
        const line = modal.querySelector(".preview-tunnel");
        assert.ok(line.classList.contains("running"));
        assert.equal(line.querySelector(".preview-tunnel-url").textContent, "https://quiet-river.trycloudflare.com");
        [...line.querySelectorAll("button")].find(button => button.textContent === "Stop").dispatch("click");
        await settle(10);
        assert.equal(modal.querySelector(".preview-tunnel"), null);
    });

    await test("Test API fills in the port; the request goes out with the headers and the answer is shown", async () => {
        const modal = dialog("preview");
        [...modal.querySelectorAll(".preview-port-actions button")].find(button => button.textContent === "Test API").dispatch("click");
        await settle();
        assert.equal(modal.querySelector(".mcp-tab.active").textContent, "API test");
        assert.equal(modal.querySelector(".preview-request-port").value, "5173");

        const method = modal.querySelector(".preview-request-line select");
        method.value = "POST";
        method.dispatch("change");
        await settle();
        const path = modal.querySelector(".preview-request-path");
        path.value = "/api/items";
        path.dispatch("input");
        const [headers, body] = modal.querySelectorAll(".preview-field textarea");
        headers.value = "Authorization: Bearer abc\nX-Trace: 1";
        headers.dispatch("input");
        body.value = "{\"a\":1}";
        body.dispatch("input");
        modal.querySelector(".preview-request").dispatch("submit");
        await settle(10);

        assert.deepEqual(server.calls.filter(call => call.url === "/api/preview/request").map(call => call.body), [{
            port: 5173, method: "POST", path: "/api/items", body: "{\"a\":1}",
            headers: [{ name: "Authorization", value: "Bearer abc" }, { name: "X-Trace", value: "1" }]
        }]);
        assert.match(modal.querySelector(".preview-status").textContent, /201 Created/);
        assert.ok(modal.querySelector(".preview-status").classList.contains("good"));
        assert.equal(modal.querySelector(".preview-result-body").textContent, JSON.stringify({ echo: "/api/items" }, null, 2), "JSON is indented");

        close("preview");
        assert.equal(backdrops().length, 0);
        assert.equal(state.previewModal, null);
    });

    /* P5-07: the Schedules dialog */
    let jobs = [{
        id: "sch_0a1b2c3d", name: "Nightly tests", cron: "0 2 * * *", timezone: "Asia/Tehran", project_id: "default", task: "run the tests",
        enabled: true, missed: "skip", approval: { mode: "deny", threshold: "medium" }, webhook: false, running: false,
        next_run_at: "2026-11-25T22:30:00.000Z", last_run: { at: "2026-11-24T22:30:05.000Z", trigger: "schedule", status: "failed", detail: "model error" },
        history: [{ at: "2026-11-24T22:30:05.000Z", trigger: "schedule", status: "failed", detail: "model error" }]
    }];
    server.on("GET", "/api/schedules", () => ({ jobs, timezone: "UTC", can_edit: true }));
    server.on("POST", "/api/schedules", ({ body }) => {
        jobs = [...jobs, { ...jobs[0], ...body, id: "sch_99999999", history: [], last_run: null }];
        return { __status: 201, body: { job: jobs.at(-1) } };
    });
    server.on("POST", "/api/schedules/sch_0a1b2c3d/run", () => ({ __status: 202, body: { started: true } }));
    server.on("POST", "/api/schedules/sch_0a1b2c3d/webhook", () => ({ enabled: true, secret: "f".repeat(48), path: "/hooks/schedules/sch_0a1b2c3d" }));
    server.on("DELETE", "/api/schedules/sch_0a1b2c3d", () => {
        jobs = jobs.filter(job => job.id !== "sch_0a1b2c3d");
        return { deleted: true };
    });

    await test("the Schedules dialog lists jobs with their next run and last result, and runs, hooks, creates and deletes them", async () => {
        document.getElementById("schedulesButton").dispatch("click");
        await settle(10);
        const modal = dialog("schedules");
        assert.ok(modal, "the dialog opened");
        const job = () => modal.querySelector(".schedule-job");
        assert.equal(job().querySelector(".schedule-job-name").textContent, "Nightly tests");
        assert.match(job().textContent, /Next: Thu 26 Nov, 02:00/, "the next run in the job's own time zone");
        assert.ok(job().querySelector(".schedule-run.failed"), "a failed last run stands out");
        const buttons = () => [...job().querySelectorAll(".schedule-job-actions button")];
        assert.deepEqual(buttons().map(button => button.textContent), ["Run now", "Turn off", "Webhook", "Delete"]);

        buttons()[0].dispatch("click");
        await settle(10);
        assert.equal(server.calls.filter(call => call.url === "/api/schedules/sch_0a1b2c3d/run").length, 1);

        buttons()[2].dispatch("click");
        await settle(10);
        assert.equal(modal.querySelector(".schedule-secret-value").textContent, "f".repeat(48), "the secret is shown once");
        assert.match(modal.querySelector(".schedule-secret").textContent, /\/hooks\/schedules\/sch_0a1b2c3d/);

        [...modal.querySelectorAll(".schedule-toolbar button")].find(button => button.textContent === "New job").dispatch("click");
        await settle();
        const form = modal.querySelector(".schedule-form");
        const name = form.querySelector("input");
        name.value = "Weekly report";
        name.dispatch("input");
        form.dispatch("submit");
        await settle(10);
        const created = server.calls.find(call => call.method === "POST" && call.url === "/api/schedules").body;
        assert.deepEqual([created.name, created.cron, created.approval], ["Weekly report", "0 9 * * *", { mode: "deny", threshold: "medium" }]);
        assert.equal(modal.querySelector(".schedule-form"), null);

        buttons()[3].dispatch("click");
        await settle();
        assert.equal(buttons()[3].textContent, "Delete?", "deleting asks twice");
        buttons()[3].dispatch("click");
        await settle(10);
        assert.deepEqual([...modal.querySelectorAll(".schedule-job-name")].map(node => node.textContent), ["Weekly report"]);

        close("schedules");
        assert.equal(state.schedulesModal, null);
    });
};
