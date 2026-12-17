"use strict";

const assert = require("assert/strict");
const fs = require("fs");
const path = require("path");
const { bootApp } = require("../../ci/visual/harness");
const admin = "agent-os-tracked-jobs-admin-fixture";
const limited = "agent-os-tracked-jobs-project-fixture";
const first = "prj-first-jobs", second = "prj-second-jobs";
const uuid = index => `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;

async function main() {
    process.env.AGENT_CONSOLE_TOKENS = JSON.stringify({ [limited]: { allowedProjects: [first], permissions: ["project:read"] } });
    const app = await bootApp(admin, { seedDataHome(home) {
        process.env.PROJECTS_ROOT = path.join(home, "fixture-projects");
        const records = Array.from({ length: 25 }, (_, index) => ({ project_id: first, job_id: uuid(index), status: "done", finished_at: 1797525792000,
            privateFixture: "do not display fixture text", run_id: "fixture-run-key", error_code: "fixture-error-code" }));
        records.splice(14, 0, { job_id: uuid(51), project_id: second, status: "cancelled", finished_at: 1797525792000 });
        fs.writeFileSync(path.join(home, "console-jobs.json"), JSON.stringify({ version: 1, records }));
    } });
    try {
        const get = (id, credential) => fetch(`${app.base}/api/projects/${id}/jobs`, { headers: credential ? { authorization: `Bearer ${credential}` } : {} });
        for (const id of [first, second]) {
            const record = await fetch(`${app.base}/api/projects`, { method: "POST", headers: { authorization: `Bearer ${admin}`, "content-type": "application/json" },
                body: JSON.stringify({ id, name: id, folder: id, createIfMissing: true, autoStart: false }) });
            assert.equal(record.status, 201, await record.text());
        }
        for (const [id, credential, status] of [[first, undefined, 401], [second, limited, 403], ["prj-not-present", admin, 404]]) {
            const refused = await get(id, credential);
            assert.equal(refused.status, status);
            const error = await refused.json();
            assert.equal(typeof error.error, "string");
            assert.equal(Object.hasOwn(error, "jobs"), false);
        }
        const own = await get(first, limited);
        assert.equal(own.status, 200);
        assert.equal(own.headers.get("cache-control"), "no-store");
        assert.deepEqual(await own.json(), { schemaVersion: 1, project_id: first, truncated: true,
            jobs: Array.from({ length: 20 }, (_, i) => ({ job_id: uuid(24 - i), project_id: first, status: "done" })) });
        assert.deepEqual(await (await get(second, admin)).json(), { schemaVersion: 1, project_id: second, truncated: false,
            jobs: [{ job_id: uuid(51), project_id: second, status: "cancelled" }] });
        console.log("1/1 passed");
    } finally {
        await app.close();
    }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
