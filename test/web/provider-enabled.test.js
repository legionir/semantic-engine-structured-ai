"use strict";

/*
|--------------------------------------------------------------------------
| Provider Enable/Disable over real HTTP
|--------------------------------------------------------------------------
|
|   POST /api/settings/providers/:id/enabled flips the PROVIDERS entry's
|   `enabled` flag and keeps every other field of the entry
|   a disabled provider is left out of the Home chat picker, and its own
|   model list answers 409 (kind "disabled"); enabling it lists again
|   the flag is validated (boolean only), unknown ids are 404, scoped
|   tokens are refused, and a broken list is never rewritten
*/

const assert = require("assert");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const { removeTempDirs } = require("../helpers/cleanup");

const WORKSPACE = fs.mkdtempSync(path.join(os.tmpdir(), "provider-enabled-"));
const DATA_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "provider-enabled-data-"));
const SCOPED = "scoped-token-provider-enabled";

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


async function main() {

    const runtime = require(path.join(REPO, "agent", "agent.js"));
    const settings = runtime.settings;
    const ProviderCatalog = require(path.join(REPO, "agent", "providers", "ProviderCatalog.js"));
    const { createServer } = require(path.join(REPO, "web", "server.js"));

    /* one OpenAI-compatible /models standing in for both providers */
    const upstream = http.createServer((req, res) => {
        res.writeHead(req.url.endsWith("/models") ? 200 : 404, { "content-type": "application/json" });
        res.end(JSON.stringify({ data: [{ id: "m-1" }, { id: "m-2" }] }));
    });
    await new Promise(resolve => upstream.listen(0, "127.0.0.1", resolve));
    const upstreamUrl = `http://127.0.0.1:${upstream.address().port}/v1`;

    const server = createServer(runtime, { apiRateLimit: 1000 });
    const address = await server.listen(0, "127.0.0.1");
    const baseUrl = `http://127.0.0.1:${address.port}`;

    const call = async (method, url, body, { token = server.token, raw = null } = {}) => {
        const response = await fetch(`${baseUrl}${url}`, {
            method,
            headers: {
                ...(body || raw ? { "content-type": "application/json" } : {}),
                ...(token ? { authorization: `Bearer ${token}` } : {})
            },
            body: raw !== null ? raw : body ? JSON.stringify(body) : undefined
        });
        const text = await response.text();
        let parsed = null;
        try { parsed = text ? JSON.parse(text) : null; } catch { parsed = text; }
        return { status: response.status, body: parsed };
    };

    const entries = () => JSON.parse(settings.get("PROVIDERS"));
    const original = [
        { id: "on-p", type: "openai-compatible", baseUrl: upstreamUrl, apiKey: "", maxTokens: 4096 },
        { id: "off-p", type: "openai-compatible", baseUrl: upstreamUrl, apiKey: "", region: "eu-1", streamUsage: "off", idleTimeoutMs: 9000 }
    ];

    try {
        settings.set("PROVIDERS", JSON.stringify(original));

        await test("the catalog keeps enabled:false, defaults to on, and refuses a non-boolean flag", () => {
            const parsed = ProviderCatalog.parse(JSON.stringify([{ ...original[0], enabled: false }, original[1]]));
            assert.strictEqual(parsed[0].enabled, false);
            assert.strictEqual("enabled" in parsed[1], false, "no flag means enabled");
            assert.strictEqual(ProviderCatalog.isEnabled(parsed[0]), false);
            assert.strictEqual(ProviderCatalog.isEnabled(parsed[1]), true);
            assert.throws(() => ProviderCatalog.parse(JSON.stringify([{ ...original[0], enabled: "no" }])), /enabled must be true or false/);
        });

        await test("both providers list in the Home chat picker while enabled", async () => {
            const listed = await call("GET", "/api/chats/models?refresh=1");
            assert.strictEqual(listed.status, 200, JSON.stringify(listed.body));
            assert.deepStrictEqual(listed.body.groups.map(group => group.name), ["on-p", "off-p"]);
        });

        await test("disabling a provider keeps its config and hides it from every model list", async () => {
            const off = await call("POST", "/api/settings/providers/off-p/enabled", { enabled: false });
            assert.strictEqual(off.status, 200, JSON.stringify(off.body));
            assert.deepStrictEqual(off.body.provider, { id: "off-p", enabled: false });
            assert.strictEqual(off.body.setting.key, "PROVIDERS");

            const saved = entries();
            assert.deepStrictEqual(saved[1], { ...original[1], enabled: false }, "id, URL, key reference and tuning are kept");
            assert.deepStrictEqual(saved[0], original[0], "the other provider is untouched");

            const picker = await call("GET", "/api/chats/models");
            assert.strictEqual(picker.status, 200);
            assert.deepStrictEqual(picker.body.groups.map(group => group.name), ["on-p"], "the disabled provider has no group");

            const own = await call("GET", "/api/models?provider=off-p");
            assert.strictEqual(own.status, 409);
            assert.strictEqual(own.body.kind, "disabled");
            assert.match(own.body.error, /disabled/);

            const other = await call("GET", "/api/models?provider=on-p");
            assert.strictEqual(other.status, 200);
            assert.deepStrictEqual(other.body.models, ["m-1", "m-2"]);
        });

        await test("a role whose model points at a disabled provider lists nothing", async () => {
            settings.set("ENDPOINT_L1_MODEL", "off-p/m-1");
            try {
                const role = await call("GET", "/api/models?role=L1");
                assert.strictEqual(role.status, 409, JSON.stringify(role.body));
                assert.strictEqual(role.body.kind, "disabled");
            } finally {
                settings.reset("ENDPOINT_L1_MODEL");
            }
        });

        await test("enabling it again restores the entry exactly and lists its models", async () => {
            const on = await call("POST", "/api/settings/providers/off-p/enabled", { enabled: true });
            assert.strictEqual(on.status, 200, JSON.stringify(on.body));
            assert.deepStrictEqual(entries(), original, "no enabled key is left behind");
            const picker = await call("GET", "/api/chats/models");
            assert.deepStrictEqual(picker.body.groups.map(group => group.name), ["on-p", "off-p"]);
            assert.deepStrictEqual(picker.body.groups[1].models, ["m-1", "m-2"], JSON.stringify(picker.body.groups[1]));
        });

        await test("the switch validates its input and its caller", async () => {
            assert.strictEqual((await call("POST", "/api/settings/providers/off-p/enabled", { enabled: "false" })).status, 400);
            assert.strictEqual((await call("POST", "/api/settings/providers/off-p/enabled", {})).status, 400);
            assert.strictEqual((await call("POST", "/api/settings/providers/nope/enabled", { enabled: false })).status, 404);
            assert.strictEqual((await call("POST", "/api/settings/providers/off-p/enabled", { enabled: false }, { token: SCOPED })).status, 403);
            assert.strictEqual((await call("POST", "/api/settings/providers/off-p/enabled", { enabled: false }, { token: "" })).status, 401);
            assert.deepStrictEqual(entries(), original, "no refused call changed the list");

            settings.set("PROVIDERS", "[not json");
            const broken = await call("POST", "/api/settings/providers/off-p/enabled", { enabled: false });
            assert.strictEqual(broken.status, 400);
            assert.strictEqual(settings.get("PROVIDERS"), "[not json", "a broken list is reported, never rewritten");
        });
    } finally {
        settings.reset("PROVIDERS");
        await server.close();
        await new Promise(resolve => upstream.close(resolve));
        removeTempDirs([WORKSPACE, DATA_HOME]);
    }

    const failed = results.filter(ok => !ok).length;

    console.log(`\n${results.length - failed}/${results.length} passed`);

    process.exit(failed ? 1 : 0);
}


main().catch(error => {
    console.error(error);
    process.exit(1);
});
