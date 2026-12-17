"use strict";

/*
|--------------------------------------------------------------------------
| Home page routes over real HTTP
|--------------------------------------------------------------------------
|
|   / is the home page, /console (and an old /?project= link) the console
|   the widget folder is seeded once with the weather and Bitcoin samples
|   a widget is validated; only the admin token changes one
|   values come through the server, trimmed to the fields; a private
|   address is refused unless DASHBOARD_PRIVATE_SOURCES allows it
|   an open page hears "dashboard:changed" when a widget is saved
|   the agent's dashboard tools use the same store
|   the direct chat: no tools, text files as text, images as images,
|   other binaries refused, a scoped token refused; Stop drops the wait
|   (HC-4); an agent envelope in
|   the answer is unwrapped
|   only the orchestrator (tools "*") has the dashboard tools
*/

const assert = require("assert");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const { removeTempDirs } = require("../helpers/cleanup");

const WORKSPACE = fs.mkdtempSync(path.join(os.tmpdir(), "home-routes-"));
const DATA_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "home-routes-data-"));
const SCOPED = "scoped-token-home-routes";

process.env.WORKSPACE_ROOT = WORKSPACE;
process.env.STRUCTURED_AI_DATA_HOME = DATA_HOME;
process.env.STRUCTURED_AI_TRUST_FILE = path.join(DATA_HOME, "trusted-workspaces.json");
process.env.AGENT_APPROVAL = "auto";
process.env.PROCESS_SANDBOX_MODE = "test";
process.env.AGENT_VERBOSE = "0";
process.env.AGENT_PRINT_FINAL = "0";
process.env.AGENT_CONSOLE_TOKENS = JSON.stringify({
    [SCOPED]: { allowedProjects: ["prj-a"], permissions: ["project:read", "project:write"] }
});

const REPO = path.resolve(__dirname, "..", "..");
const results = [];


async function test(name, fn) {

    try {
        await fn();
        results.push(true);
        console.log(`  ok   ${name}`);
    } catch (error) {
        results.push(false);
        console.log(`  FAIL ${name}`);
        console.log(`       ${error && error.stack || error}`);
    }
}


/* a JSON API on loopback, standing in for a public one */
function startSource() {

    const server = http.createServer((req, res) => {
        res.writeHead(200, { "content-type": "application/json" });
        if (req.url.startsWith("/price")) {
            res.end(JSON.stringify({ bitcoin: { usd: 91234.5, usd_24h_change: -1.5 }, secret: "not for the browser" }));
        } else {
            res.end(JSON.stringify({ items: [{ pair: "EUR/USD", rate: 1.08 }, { pair: "GBP/USD", rate: 1.27 }, { pair: "USD/JPY", rate: 151 }] }));
        }
    });

    return new Promise(resolve => server.listen(0, "127.0.0.1", () => resolve(server)));
}


async function main() {

    const runtime = require(path.join(REPO, "agent", "agent.js"));
    const settings = runtime.settings;
    const { createServer } = require(path.join(REPO, "web", "server.js"));
    const tools = require(path.join(REPO, "agent", "tools"));

    const source = await startSource();
    const sourceUrl = `http://127.0.0.1:${source.address().port}`;

    const server = createServer(runtime, { apiRateLimit: 1000 });
    const address = await server.listen(0, "127.0.0.1");
    const baseUrl = `http://127.0.0.1:${address.port}`;

    const call = async (method, url, body, { token = server.token } = {}) => {
        const response = await fetch(`${baseUrl}${url}`, {
            method,
            headers: {
                ...(body ? { "content-type": "application/json" } : {}),
                ...(token ? { authorization: `Bearer ${token}` } : {})
            },
            body: body ? JSON.stringify(body) : undefined
        });
        const text = await response.text();
        let parsed = null;
        try { parsed = text ? JSON.parse(text) : null; } catch { parsed = text; }
        return { status: response.status, body: parsed };
    };

    await test("/ is the home page; /console and an old /?project= link are the console", async () => {

        const home = await (await fetch(`${baseUrl}/`)).text();
        assert.match(home, /data-entry="\/home\/home\.js"/);
        assert.match(home, /id="homeChat"/);

        /* three tabs, Home · Chat · Projects; Home is the one open on load */
        const tabs = [...home.matchAll(/<button[^>]*role="tab"[^>]*>/g)].map(match => match[0]);
        assert.deepStrictEqual(tabs.map(tag => /data-tab="(\w+)"/.exec(tag)[1]), ["home", "chat", "projects"]);
        assert.deepStrictEqual(tabs.map(tag => /aria-selected="(\w+)"/.exec(tag)[1]), ["true", "false", "false"]);
        assert.match(home, /id="homePanelHome"(?![^>]*hidden)[^>]*>/);
        assert.match(home, /id="homePanelChat"[^>]*hidden/);
        assert.match(home, /id="homePanelProjects"[^>]*hidden/);

        for (const url of ["/console", "/console/", "/?project=prj-a"]) {
            const page = await (await fetch(`${baseUrl}${url}`)).text();
            assert.match(page, /<title>structured-ai console<\/title>/, url);
        }
    });

    await test("the widget folder starts with the weather and Bitcoin samples, grouped by section", async () => {

        const listed = await call("GET", "/api/dashboard");
        assert.strictEqual(listed.status, 200, JSON.stringify(listed.body));
        assert.strictEqual(listed.body.dir, path.join(DATA_HOME, "dashboard", "widgets"));
        assert.deepStrictEqual(listed.body.sections.map(section => section.name), ["Today", "Markets"]);
        assert.deepStrictEqual(listed.body.sections.flatMap(section => section.widgets.map(widget => widget.id)), ["weather", "bitcoin"]);
        assert.strictEqual(listed.body.can_edit, true);

        /* deleted samples stay deleted: the folder is the user's now */
        fs.unlinkSync(path.join(listed.body.dir, "weather.json"));
        const again = await call("GET", "/api/dashboard");
        assert.deepStrictEqual(again.body.sections.flatMap(section => section.widgets.map(widget => widget.id)), ["bitcoin"]);
    });

    await test("a widget is validated, saved by the admin only, and a broken file is reported", async () => {

        const bad = await call("PUT", "/api/dashboard/widgets/price", { title: "Price", source: { url: "ftp://x" }, fields: [] });
        assert.strictEqual(bad.status, 400);
        assert.match(bad.body.error, /http or https/);

        const mismatched = await call("PUT", "/api/dashboard/widgets/price", { id: "other", title: "x", text: "y" });
        assert.strictEqual(mismatched.status, 400);

        const widget = {
            title: "Price",
            section: "Markets",
            order: 5,
            source: { url: `${sourceUrl}/price`, refresh: 60 },
            fields: [
                { label: "USD", path: "bitcoin.usd", format: "currency", currency: "usd" },
                { label: "24h", path: "bitcoin.usd_24h_change", format: "percent", signed: true, suffix: " pts" }
            ]
        };

        const scoped = await call("PUT", "/api/dashboard/widgets/price", widget, { token: SCOPED });
        assert.strictEqual(scoped.status, 403);

        const saved = await call("PUT", "/api/dashboard/widgets/price", widget);
        assert.strictEqual(saved.status, 200, JSON.stringify(saved.body));
        assert.strictEqual(saved.body.widget.fields[0].currency, "USD");
        assert.strictEqual(saved.body.widget.fields[1].suffix, " pts");

        fs.writeFileSync(path.join(DATA_HOME, "dashboard", "widgets", "broken.json"), "{ nope");

        const listed = await call("GET", "/api/dashboard", null, { token: SCOPED });
        assert.strictEqual(listed.status, 200);
        assert.strictEqual(listed.body.can_edit, false);
        assert.deepStrictEqual(listed.body.sections[0].widgets.map(item => item.id), ["price", "bitcoin"]);
        assert.strictEqual(listed.body.errors[0].file, "broken.json");
        assert.match(listed.body.errors[0].error, /not valid JSON/);
    });

    await test("values come through the server, trimmed to the fields; private addresses need the setting", async () => {

        const refused = await call("GET", "/api/dashboard/widgets/price/data");
        assert.strictEqual(refused.status, 200);
        assert.strictEqual(refused.body.ok, false);
        assert.match(refused.body.error, /not an allowed address.*DASHBOARD_PRIVATE_SOURCES/);

        settings.set("DASHBOARD_PRIVATE_SOURCES", true);

        const data = await call("GET", "/api/dashboard/widgets/price/data?force=1");
        assert.strictEqual(data.body.ok, true, JSON.stringify(data.body));
        assert.deepStrictEqual(data.body.values, [91234.5, -1.5]);
        assert.ok(!JSON.stringify(data.body).includes("not for the browser"));

        const unknown = await call("GET", "/api/dashboard/widgets/nothing/data");
        assert.strictEqual(unknown.status, 404);
    });

    await test("an open home page hears dashboard:changed when a widget is saved", async () => {

        const controller = new AbortController();
        const response = await fetch(`${baseUrl}/api/dashboard/stream`, {
            headers: { authorization: `Bearer ${server.token}` },
            signal: controller.signal
        });
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let seen = "";

        const first = await reader.read();
        seen += decoder.decode(first.value);
        assert.match(seen, /"hello"/);

        await call("PUT", "/api/dashboard/widgets/note", { title: "Note", text: "Ship on Friday" });

        const deadline = Date.now() + 5000;
        while (!/dashboard:changed/.test(seen) && Date.now() < deadline) {
            const chunk = await reader.read();
            if (chunk.done) break;
            seen += decoder.decode(chunk.value);
        }

        controller.abort();
        assert.match(seen, /dashboard:changed/);
    });

    await test("the agent's dashboard tools add, list and remove widgets through the same store", async () => {

        const saved = await tools.executeTool("dashboard_widget_save", {
            widget: {
                id: "rates",
                title: "Rates",
                section: "Markets",
                display: "list",
                items: "items",
                limit: 2,
                source: { url: `${sourceUrl}/rates`, refresh: 300 },
                fields: [{ label: "Pair", path: "pair" }, { label: "Rate", path: "rate", format: "number", decimals: 2 }]
            }
        });
        assert.strictEqual(saved.saved, true, JSON.stringify(saved));

        const data = await call("GET", "/api/dashboard/widgets/rates/data");
        assert.deepStrictEqual(data.body.rows, [["EUR/USD", 1.08], ["GBP/USD", 1.27]]);
        assert.strictEqual(data.body.total, 3);

        const listed = await tools.executeTool("dashboard_widgets", {});
        assert.ok(listed.sections.some(section => section.widgets.some(widget => widget.id === "rates")));

        await assert.rejects(() => tools.executeTool("dashboard_widget_save", { widget: { id: "Bad Id", title: "x", text: "y" } }), /id must be/);

        const removed = await tools.executeTool("dashboard_widget_remove", { id: "rates" });
        assert.strictEqual(removed.removed, true);
    });

    await test("direct chat: no tools, text files as text, images as images, other binaries refused", async () => {

        const requests = [];
        const original = runtime.callAI;
        runtime.callAI = async options => {
            requests.push(options);
            return { model: "test-model", choices: [{ message: { content: "Hello **there**" } }] };
        };

        try {
            const scoped = await call("GET", "/api/chats", null, { token: SCOPED });
            assert.strictEqual(scoped.status, 403);

            const created = await call("POST", "/api/chats");
            assert.strictEqual(created.status, 201);
            const id = created.body.chat.id;

            const empty = await call("POST", `/api/chats/${id}/messages`, { content: "  " });
            assert.strictEqual(empty.status, 400);

            const binary = await call("POST", `/api/chats/${id}/messages`, {
                content: "what is this?",
                attachments: [{ name: "a.bin", type: "application/octet-stream", data: Buffer.from([0, 1, 2, 255]).toString("base64") }]
            });
            assert.strictEqual(binary.status, 415);
            assert.strictEqual(requests.length, 0);

            const sent = await call("POST", `/api/chats/${id}/messages`, {
                content: "Summarise the notes and the picture",
                attachments: [
                    { name: "notes.txt", type: "text/plain", data: Buffer.from("milk, eggs").toString("base64") },
                    { name: "dot.png", type: "image/png", data: "data:image/png;base64,iVBORw0KGgo=" }
                ]
            });
            assert.strictEqual(sent.status, 200, JSON.stringify(sent.body));

            const messages = sent.body.chat.messages;
            assert.deepStrictEqual(messages.map(message => message.role), ["user", "assistant"]);
            assert.strictEqual(messages[1].content, "Hello **there**");
            assert.strictEqual(messages[1].model, "test-model");
            assert.strictEqual(sent.body.chat.title, "Summarise the notes and the picture");
            assert.ok(!("data" in messages[0].attachments[0]), "attachment bodies stay on the server");

            const request = requests[0];
            assert.strictEqual(request.tools, undefined);
            assert.strictEqual(request.responseFormat, null);
            assert.strictEqual(request.messages[0].role, "system");
            const parts = request.messages[1].content;
            assert.ok(parts.some(part => part.type === "text" && part.text.includes("milk, eggs")));
            assert.ok(parts.some(part => part.type === "image_url" && part.image_url.url.startsWith("data:image/png;base64,")));

            const listed = await call("GET", "/api/chats");
            assert.strictEqual(listed.body.chats[0].id, id);

            /* a failed model call is kept as an error message, not a crash */
            runtime.callAI = async () => { throw new Error("quota exceeded"); };
            const failed = await call("POST", `/api/chats/${id}/messages`, { content: "again" });
            assert.strictEqual(failed.status, 200);
            assert.strictEqual(failed.body.chat.messages.at(-1).role, "error");
            assert.match(failed.body.chat.messages.at(-1).content, /quota exceeded/);
            assert.doesNotMatch(failed.body.chat.messages.at(-1).content, /choose the model again/);

            /* a stale bare choice (saved before the picker named its
               provider) is refused with a hint on how to fix it */
            runtime.callAI = async () => {
                throw Object.assign(new Error('unknown provider id "openrouter_p" in "openrouter_p/stealth/tinsel-alpha"'), { code: "unknown_provider" });
            };
            const stale = await call("POST", `/api/chats/${id}/messages`, { content: "once more", model: "openrouter_p/stealth/tinsel-alpha" });
            assert.strictEqual(stale.body.chat.messages.at(-1).role, "error");
            assert.match(stale.body.chat.messages.at(-1).content, /unknown provider id "openrouter_p"/);
            assert.match(stale.body.chat.messages.at(-1).content, /choose the model again from the picker/);

            assert.strictEqual((await call("DELETE", `/api/chats/${id}`)).status, 200);
            assert.strictEqual((await call("GET", `/api/chats/${id}`)).status, 404);
            assert.strictEqual((await call("GET", "/api/chats/../../etc")).status, 404);
        } finally {
            runtime.callAI = original;
        }
    });

    await test("the chat's model picker lists every provider (no default group), and a chosen model reaches the call", async () => {

        /* an OpenAI-compatible /models for one provider */
        const provider = http.createServer((req, res) => {
            res.writeHead(req.url.endsWith("/models") ? 200 : 404, { "content-type": "application/json" });
            res.end(JSON.stringify({ data: [{ id: "pick-a" }, { id: "pick-b" }] }));
        });
        await new Promise(resolve => provider.listen(0, "127.0.0.1", resolve));
        const providerUrl = `http://127.0.0.1:${provider.address().port}/v1`;

        const requests = [];
        const original = runtime.callAI;
        runtime.callAI = async options => {
            requests.push(options);
            return { model: "test-model", choices: [{ message: { content: "ok" } }] };
        };

        try {
            settings.set("PROVIDERS", JSON.stringify([
                { id: "pp", type: "openai-compatible", baseUrl: providerUrl, apiKey: "" }
            ]));

            const listed = await call("GET", "/api/chats/models");
            assert.strictEqual(listed.status, 200, JSON.stringify(listed.body));
            assert.deepStrictEqual(listed.body.groups.map(group => group.name), ["pp"], "one group per provider, no virtual default");
            const group = listed.body.groups.find(item => item.name === "pp");
            assert.strictEqual(group.prefix, "pp");
            assert.deepStrictEqual(group.models, ["pick-a", "pick-b"]);
            assert.ok(!Number.isNaN(Date.parse(group.fetched_at)), "the group says when it was fetched");
            assert.ok(listed.body.errors, "errors are reported per group, not fatal");

            /* C3-3: a provider whose list fails carries its error and its kind on its own group */
            settings.set("PROVIDERS", JSON.stringify([
                { id: "pp", type: "openai-compatible", baseUrl: providerUrl, apiKey: "" },
                { id: "gone", type: "openai-compatible", baseUrl: "http://127.0.0.1:9/v1", apiKey: "" }
            ]));
            const partial = await call("GET", "/api/chats/models?refresh=1");
            assert.strictEqual(partial.status, 200);
            const gone = partial.body.groups.find(item => item.name === "gone");
            assert.deepStrictEqual(gone.models, []);
            assert.ok(gone.error, "the failed group says why");
            assert.strictEqual(gone.error_kind, "unreachable");
            assert.deepStrictEqual(partial.body.groups.find(item => item.name === "pp").models, ["pick-a", "pick-b"], "the other provider still lists");
            settings.set("PROVIDERS", JSON.stringify([
                { id: "pp", type: "openai-compatible", baseUrl: providerUrl, apiKey: "" }
            ]));

            const refreshed = await call("GET", "/api/chats/models?refresh=1");
            assert.strictEqual(refreshed.status, 200);
            assert.ok(Date.parse(refreshed.body.groups[0].fetched_at) >= Date.parse(group.fetched_at), "refresh fetches again");

            const created = await call("POST", "/api/chats");
            const id = created.body.chat.id;

            const chosen = await call("POST", `/api/chats/${id}/messages`, { content: "use pp", model: "pp/pick-a" });
            assert.strictEqual(chosen.status, 200, JSON.stringify(chosen.body));
            assert.strictEqual(requests[0].agentDefinition.model, "pp/pick-a", "the chosen model reaches the model call");
            assert.strictEqual(chosen.body.chat.messages.at(-1).model, "test-model");

            const auto = await call("POST", `/api/chats/${id}/messages`, { content: "auto" });
            assert.strictEqual(auto.status, 200, JSON.stringify(auto.body));
            assert.strictEqual(requests[1].agentDefinition.model, undefined, "no model chosen means no agent model");

            /* a model name is capped before any call goes out */
            const long = await call("POST", `/api/chats/${id}/messages`, { content: "x", model: "m".repeat(301) });
            assert.strictEqual(long.status, 400);
            assert.strictEqual(requests.length, 2);

            /* the picker sits behind the same gate as the chats themselves */
            const scoped = await call("GET", "/api/chats/models", null, { token: SCOPED });
            assert.strictEqual(scoped.status, 403);
        } finally {
            runtime.callAI = original;
            settings.reset("PROVIDERS");
            await new Promise(resolve => provider.close(resolve));
        }
    });

    await test("the chat list carries a preview and a pinned flag; the pin endpoint toggles it", async () => {

        const requests = [];
        const original = runtime.callAI;
        runtime.callAI = async () => ({ model: "test-model", choices: [{ message: { content: "The race is in the listener setup." } }] });

        try {
            const created = await call("POST", "/api/chats");
            const id = created.body.chat.id;

            await call("POST", `/api/chats/${id}/messages`, { content: "why is the login test flaky?" });

            const listed = await call("GET", "/api/chats");
            const item = listed.body.chats.find(chat => chat.id === id);
            assert.ok(item, "the chat is listed");
            assert.strictEqual(item.pinned, false);
            assert.strictEqual(item.preview, "The race is in the listener setup.");

            const pinned = await call("PUT", `/api/chats/${id}/pin`, { pinned: true });
            assert.strictEqual(pinned.status, 200, JSON.stringify(pinned.body));
            assert.strictEqual(pinned.body.chat.pinned, true);

            const again = await call("GET", "/api/chats");
            const pinnedItem = again.body.chats.find(chat => chat.id === id);
            assert.strictEqual(pinnedItem.pinned, true);
            assert.strictEqual(again.body.chats[0].id, id, "pinned chats come first");

            const unknown = await call("PUT", "/api/chats/chat-nope/pin", { pinned: true });
            assert.strictEqual(unknown.status, 404);

            const unpinned = await call("PUT", `/api/chats/${id}/pin`, { pinned: false });
            assert.strictEqual(unpinned.body.chat.pinned, false);

            /* F1-5: a long press in the sheet renames; a later send keeps the name */
            const renamed = await call("PUT", `/api/chats/${id}/title`, { title: "  Login   race  " });
            assert.strictEqual(renamed.status, 200, JSON.stringify(renamed.body));
            assert.strictEqual(renamed.body.chat.title, "Login race");
            const blank = await call("PUT", `/api/chats/${id}/title`, { title: "   " });
            assert.strictEqual(blank.status, 400);
            await call("POST", `/api/chats/${id}/messages`, { content: "and the fix?" });
            const kept = await call("GET", `/api/chats/${id}`);
            assert.strictEqual(kept.body.chat.title, "Login race", "send() does not overwrite a chosen name");

            await call("DELETE", `/api/chats/${id}`);
        } finally {
            runtime.callAI = original;
        }
    });

    await test("POST /api/chats/:id/stop drops the wait for an answer and frees the chat (HC-4)", async () => {

        const { waitFor } = require("../helpers/wait-for");
        const original = runtime.callAI;
        let asked = 0;
        let late = null;
        runtime.callAI = () => {
            asked += 1;
            return new Promise(resolve => { late = resolve; });
        };

        try {
            const created = await call("POST", "/api/chats");
            const id = created.body.chat.id;

            assert.deepStrictEqual((await call("POST", `/api/chats/${id}/stop`)).body, { stopped: false }, "nothing to stop yet");

            const sending = call("POST", `/api/chats/${id}/messages`, { content: "a long question" });
            await waitFor(() => asked === 1, { label: "the model being asked" });

            const stopped = await call("POST", `/api/chats/${id}/stop`);
            assert.strictEqual(stopped.status, 200);
            assert.deepStrictEqual(stopped.body, { stopped: true });

            const sent = await sending;
            assert.strictEqual(sent.status, 200);
            const last = sent.body.chat.messages.at(-1);
            assert.strictEqual(last.role, "error");
            assert.strictEqual(last.stopped, true);
            assert.match(last.content, /^Stopped/);

            /* a late answer is discarded, and the chat takes the next message */
            late({ model: "test-model", choices: [{ message: { content: "too late" } }] });
            assert.deepStrictEqual((await call("POST", `/api/chats/${id}/stop`)).body, { stopped: false }, "stopped once only");

            runtime.callAI = async () => ({ model: "test-model", choices: [{ message: { content: "next answer" } }] });
            const next = await call("POST", `/api/chats/${id}/messages`, { content: "again" });
            assert.strictEqual(next.status, 200);
            assert.deepStrictEqual(next.body.chat.messages.map(message => message.content).slice(-2), ["again", "next answer"]);
            assert.ok(!next.body.chat.messages.some(message => message.content === "too late"));

            assert.strictEqual((await call("POST", `/api/chats/${id}/stop`, null, { token: SCOPED })).status, 403, "a scoped token may not stop");
            await call("DELETE", `/api/chats/${id}`);
        } finally {
            runtime.callAI = original;
        }
    });

    await test("/api/conversations reports the plan's progress for the Continue card", async () => {

        const Planning = require(path.join(REPO, "agent", "tools", "planning"));
        const planFile = Planning._planPath;
        const plan = {
            objective: "Refactor auth middleware",
            phases: [{
                id: "p1",
                title: "All of it",
                status: "in_progress",
                steps: [
                    { id: "s1", title: "one", status: "done" },
                    { id: "s2", title: "two", status: "done" },
                    { id: "s3", title: "three", status: "done" },
                    { id: "s4", title: "four", status: "done" },
                    { id: "s5", title: "five", status: "in_progress" },
                    { id: "s6", title: "six", status: "pending" },
                    { id: "s7", title: "seven", status: "pending" },
                    { id: "s8", title: "eight", status: "pending" }
                ]
            }]
        };

        fs.mkdirSync(path.dirname(planFile), { recursive: true });
        fs.writeFileSync(planFile, JSON.stringify(plan));

        try {
            const listed = await call("GET", "/api/conversations");
            assert.strictEqual(listed.status, 200);

            const foreground = listed.body.conversations.find(item => item.project_id === null);
            assert.ok(foreground, "the foreground conversation is listed");
            assert.ok(foreground.plan, "the plan progress is reported");
            assert.strictEqual(foreground.plan.done, 4);
            assert.strictEqual(foreground.plan.total, 8);
            assert.strictEqual(foreground.plan.complete, false);
        } finally {
            fs.rmSync(planFile, { force: true });
        }
    });

    await test("a model that answers the plain chat with the agent envelope shows the answer, not the JSON", () => {

        const DirectChat = require(path.join(REPO, "agent", "dashboard", "DirectChat"));
        const envelope = JSON.stringify({ version: "1.0", action: "final", tool_calls: null, response: { type: "text", content: "سلام! چطور کمک کنم؟" } });

        assert.strictEqual(DirectChat.unwrapEnvelope(envelope), "سلام! چطور کمک کنم؟");
        assert.strictEqual(DirectChat.unwrapEnvelope(`  ${envelope}\n`), "سلام! چطور کمک کنم؟");

        /* anything else is left as written, including JSON the user asked for */
        const asked = JSON.stringify({ action: "tool_call", response: null });
        assert.strictEqual(DirectChat.unwrapEnvelope(asked), asked);
        assert.strictEqual(DirectChat.unwrapEnvelope("{\"name\": \"x\"}"), "{\"name\": \"x\"}");
        assert.strictEqual(DirectChat.unwrapEnvelope("{\"action\": broken"), "{\"action\": broken");
        assert.strictEqual(DirectChat.unwrapEnvelope("plain answer"), "plain answer");
    });

    await test("the orchestrator can use the dashboard tools; the specialists stay narrow", () => {

        const agents = JSON.parse(fs.readFileSync(path.join(REPO, "agent", "registry", "agents.json"), "utf8"));
        const skills = JSON.parse(fs.readFileSync(path.join(REPO, "agent", "registry", "skills.json"), "utf8"));
        const main = agents.find(agent => agent.name === "main_agent");
        const skill = skills.find(item => item.name === "home_dashboard");

        assert.strictEqual(main.tools, "*", "main_agent is granted every registered tool, the dashboard ones included");
        assert.ok(skill, "the home_dashboard skill is in the index the orchestrator reads");

        for (const agent of agents.filter(item => Array.isArray(item.tools))) {
            assert.ok(!agent.tools.some(tool => tool.startsWith("dashboard_")), `${agent.name} has no business changing the home page`);
        }
    });

    await server.close();
    await new Promise(resolve => source.close(resolve));

    removeTempDirs([WORKSPACE, DATA_HOME]);

    const failed = results.filter(ok => !ok).length;

    console.log(`\n${results.length - failed}/${results.length} home route checks passed`);

    process.exit(failed ? 1 : 0);
}


main().catch(error => {
    console.error(error);
    process.exit(1);
});
