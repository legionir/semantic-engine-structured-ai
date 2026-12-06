"use strict";

/*
|--------------------------------------------------------------------------
| Sandbox transparency in /api/health (RT-22)
|--------------------------------------------------------------------------
|
|   - terminal: whether terminal_exec can run at all (mode != deny)
|   - isolated: whether commands run confined (bwrap/docker/podman);
|     test mode filters credentials but shares the host filesystem
|--------------------------------------------------------------------------
*/

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const TEMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "sandbox-health-")));

process.env.WORKSPACE_ROOT = path.join(TEMP, "ws");
fs.mkdirSync(process.env.WORKSPACE_ROOT, { recursive: true });

const REPO = path.resolve(__dirname, "..", "..");
const settings = require(path.join(REPO, "agent", "config"));
const { Observability } = require(path.join(REPO, "agent", "runtime", "Observability"));

const results = [];


async function test(name, fn) {

    try {
        await fn();
        results.push({ name, ok: true });
        console.log(`  ok   ${name}`);
    } catch (error) {
        results.push({ name, ok: false, error });
        console.log(`  FAIL ${name}`);
        console.log(`       ${error.stack}`);
    }
}


async function main() {

    const cases = [
        ["deny", { terminal: false, isolated: false }],
        ["bwrap", { terminal: true, isolated: true }],
        ["docker", { terminal: true, isolated: true }],
        ["podman", { terminal: true, isolated: true }],
        ["test", { terminal: true, isolated: false }]
    ];

    for (const [mode, expected] of cases) {

        await test(`sandbox mode ${mode} reports terminal=${expected.terminal} isolated=${expected.isolated}`, async () => {

            await settings.set("PROCESS_SANDBOX_MODE", mode);

            const observability = new Observability();
            const health = observability.health();

            assert.equal(health.sandbox.mode, mode);
            assert.equal(health.sandbox.terminal, expected.terminal, "terminal flag");
            assert.equal(health.sandbox.isolated, expected.isolated, "isolated flag");
        });
    }

    await settings.reset("PROCESS_SANDBOX_MODE");

    let failed = 0;

    for (const item of results) {
        if (!item.ok) failed++;
    }

    console.log(`\n  ${results.length - failed}/${results.length} passed`);
    process.exit(failed > 0 ? 1 : 0);
}


main().catch(error => {
    console.error(error);
    process.exit(1);
});
