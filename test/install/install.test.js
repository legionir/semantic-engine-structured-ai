"use strict";

/* Plan I1/I2: installing and running without a compiler, in Docker. */

const assert = require("assert");
const fs = require("fs");
const path = require("path");

process.env.AGENT_VERBOSE = "0";

const REPO = path.resolve(__dirname, "..", "..");
const results = [];

async function test(name, fn) {
    try {
        await fn();
        results.push(true);
        console.log(`  ok   ${name}`);
    } catch (error) {
        results.push(false);
        console.log(`  FAIL ${name}\n       ${error && error.stack || error}`);
    }
}

/* environment variables Node.js or the base image itself understand */
const NODE_ENVIRONMENT = new Set(["NODE_ENV", "NODE_OPTIONS", "NODE_EXTRA_CA_CERTS", "PATH", "HOME", "TZ", "LANG"]);


async function main() {

    await test("plan I1: node-pty is an optional dependency, recorded so in the lock file", () => {
        const pkg = JSON.parse(fs.readFileSync(path.join(REPO, "package.json"), "utf8"));
        assert.equal(pkg.dependencies["node-pty"], undefined);
        assert.ok(pkg.optionalDependencies["node-pty"]);
        const lock = JSON.parse(fs.readFileSync(path.join(REPO, "package-lock.json"), "utf8"));
        assert.equal(lock.packages["node_modules/node-pty"].optional, true);
    });

    await test("plan I2: every ENV in the Dockerfile is a registered setting or one Node.js knows", () => {
        const schema = require(path.join(REPO, "agent", "config", "SettingsSchema"));
        const known = new Set(schema.DEFINITIONS.map(item => item.key));
        const names = [...fs.readFileSync(path.join(REPO, "Dockerfile"), "utf8").matchAll(/^ENV\s+([A-Z0-9_]+)/gm)].map(match => match[1]);
        assert.ok(names.length > 0);
        for (const name of names) assert.ok(known.has(name) || NODE_ENVIRONMENT.has(name), `${name} is set in the Dockerfile but nothing reads it`);
    });

    await test("plan I2: the compose file runs commands through bwrap with the profiles it needs", () => {
        const compose = fs.readFileSync(path.join(REPO, "deploy", "docker-compose.bwrap.yml"), "utf8");
        assert.match(compose, /PROCESS_SANDBOX_MODE: bwrap/);
        /* the seccomp profile narrows unconfined: allow by default, deny escalation */
        assert.match(compose, /seccomp=\.\/seccomp-bwrap\.json/);
        const profile = JSON.parse(fs.readFileSync(path.join(REPO, "deploy", "seccomp-bwrap.json"), "utf8"));
        assert.equal(profile.defaultAction, "SCMP_ACT_ALLOW");
        const denied = profile.syscalls[0].names;
        for (const name of ["kexec_load", "init_module", "finit_module", "bpf", "perf_event_open"]) {
            assert.ok(denied.includes(name), `${name} must stay denied`);
        }
        assert.match(compose, /apparmor=unconfined/);
        assert.match(compose, /systempaths=unconfined/, "bwrap mounts its own /proc");
        assert.match(fs.readFileSync(path.join(REPO, "Dockerfile"), "utf8"), /bubblewrap/);
    });

    await test("plan I2: the doctor in a container says commands will not run, and why", () => {
        const doctor = require(path.join(REPO, "agent", "tools", "process", "SandboxDoctor"));
        const store = { get: key => (key === "PROCESS_SANDBOX_MODE" ? "deny" : null) };
        const inside = doctor.diagnose({ settingsStore: store, container: true });
        assert.equal(inside.status, "disabled");
        assert.match(inside.warnings.join(" "), /Commands will not run: this is a container[\s\S]*docker-compose\.bwrap\.yml/);
        assert.deepEqual(doctor.diagnose({ settingsStore: store, container: false }).warnings, []);
        assert.equal(doctor.insideContainer(file => file === "/.dockerenv"), true);
        assert.equal(doctor.insideContainer(() => false), Boolean(process.env.KUBERNETES_SERVICE_HOST));
    });

    await test("plan I3/I4: the doctor's model check asks the endpoint itself", async () => {
        const http = require("http");
        const { endpointCheck } = require(path.join(REPO, "agent", "cli", "ServerDoctor"));
        const server = http.createServer((req, res) => {
            res.setHeader("content-type", "application/json");
            if (req.url === "/api/tags") return res.end(JSON.stringify({ models: [{ name: "qwen2.5-coder:7b" }, { name: "llama3:latest" }] }));
            if (req.headers.authorization !== "Bearer right-key") { res.statusCode = 401; return res.end("{}"); }
            res.end(JSON.stringify({ data: [{ id: "gpt-test" }] }));
        });
        await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
        const base = `http://127.0.0.1:${server.address().port}`;
        const store = values => ({ get: key => values[key] ?? null });
        try {
            const ok = await endpointCheck(store({ AGENT_BASE_URL: `${base}/v1`, AGENT_API_KEY: "right-key", ENDPOINT_MAIN_MODEL: "gpt-test" }));
            assert.equal(ok.status, "ok", ok.detail);
            const refused = await endpointCheck(store({ AGENT_BASE_URL: `${base}/v1`, AGENT_API_KEY: "wrong-key", ENDPOINT_MAIN_MODEL: "gpt-test" }));
            assert.equal(refused.status, "fail");
            assert.match(refused.detail, /refused the API key \(401\)/);
            const missing = await endpointCheck(store({ AGENT_BASE_URL: `${base}/v1`, AGENT_API_KEY: "right-key", ENDPOINT_MAIN_MODEL: "gpt-other" }));
            assert.equal(missing.status, "warn");
            assert.match(missing.detail + missing.hint, /does not list the model "gpt-other"[\s\S]*gpt-test/);
            const ollama = await endpointCheck(store({ AGENT_PROVIDER: "ollama", AGENT_BASE_URL: base, ENDPOINT_MAIN_MODEL: "llama3" }));
            assert.equal(ollama.status, "ok", "a local Ollama needs no key; llama3 matches llama3:latest");
        } finally {
            server.close();
        }
        const down = await endpointCheck(store({ AGENT_BASE_URL: base.replace(/:\d+$/, ":1") + "/v1", ENDPOINT_MAIN_MODEL: "x" }));
        assert.equal(down.status, "fail");
        assert.match(down.detail, /did not answer/);
        const remoteNoKey = await endpointCheck(store({ AGENT_BASE_URL: "https://api.example.com/v1" }), { fetchImpl: () => assert.fail("must not call out without a key") });
        assert.equal(remoteNoKey.status, "warn");
        const viaCompat = await endpointCheck(store({ AGENT_BASE_URL: "http://localhost:11434/v1", ENDPOINT_MAIN_MODEL: "llama3" }), {
            fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ data: [{ id: "llama3" }] }) })
        });
        assert.equal(viaCompat.status, "warn");
        assert.match(viaCompat.detail + viaCompat.hint, /cut silently[\s\S]*AGENT_PROVIDER=ollama/);
    });

    console.log(`\n${results.filter(Boolean).length}/${results.length} passed`);
    process.exit(results.every(Boolean) ? 0 : 1);
}

main().catch(error => {
    console.error(error);
    process.exit(1);
});
