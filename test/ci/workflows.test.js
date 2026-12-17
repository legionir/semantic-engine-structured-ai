"use strict";

/*
|--------------------------------------------------------------------------
| CI cost stays bounded (plan T4)
|--------------------------------------------------------------------------
|
| Every job has a timeout, every Node setup caches npm, Windows runs Node
| 22 only, the old unused workflow copy is gone, and a pull request starts
| at most 40 jobs. Parse YAML so key order has no effect; matrices must use
| the explicit `include:` form so
| the count is exact.
|--------------------------------------------------------------------------
*/

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const YAML = require("yaml");

const REPO = path.resolve(__dirname, "..", "..");
const DIR = path.join(REPO, ".github", "workflows");
const results = [];

function test(name, fn) {
    try {
        fn();
        results.push(true);
        console.log(`  ok   ${name}`);
    } catch (error) {
        results.push(false);
        console.log(`  FAIL ${name}\n       ${error.message}`);
    }
}

function parse(text, name) {
    const flow = YAML.parse(text);
    assert.ok(flow?.jobs && typeof flow.jobs === "object", `${name}: missing jobs`);
    const triggers = flow.on;
    const pullRequest = typeof triggers === "string" ? triggers === "pull_request"
        : Array.isArray(triggers) ? triggers.includes("pull_request") : Object.hasOwn(triggers || {}, "pull_request");
    return { name, pullRequest, jobs: Object.entries(flow.jobs).map(([id, config]) => ({ ...config, id })) };
}

function matrixRows(job) {
    const matrix = job.strategy?.matrix;
    if (matrix === undefined) return null;
    assert.ok(matrix && Object.keys(matrix).length === 1 && Array.isArray(matrix.include) && matrix.include.length > 0,
        `${job.name}: use a nonempty explicit matrix include list with no expansion axes`);
    return matrix.include;
}

const workflows = fs.readdirSync(DIR).filter(name => /\.ya?ml$/.test(name)).map(name => parse(fs.readFileSync(path.join(DIR, name), "utf8"), name));

// The position and formatting of the keys are deliberately different in each row.
test("explicit matrix rows are parsed in either key order", () => {
    const flow = parse(`on: [pull_request, push]
jobs:
  suite:
    strategy:
      matrix:
        include:
          - node: 22
            os: windows-latest
          - { os: ubuntu-latest, node: "20" }
`, "reordered.yml");
    assert.equal(flow.pullRequest, true);
    assert.deepEqual(matrixRows(flow.jobs[0]), [{ node: 22, os: "windows-latest" }, { os: "ubuntu-latest", node: "20" }]);
});

test("every job of every workflow has timeout-minutes", () => {
    const missing = workflows.flatMap(flow => flow.jobs.filter(job => !Number.isInteger(job["timeout-minutes"]) || job["timeout-minutes"] <= 0).map(job => `${flow.name}:${job.name}`));
    assert.deepEqual(missing, []);
});

test("workflow dependencies refer to jobs in the same workflow", () => {
    for (const flow of workflows) {
        const jobs = new Set(flow.jobs.map(job => job.id));
        for (const job of flow.jobs) {
            for (const dependency of [job.needs || []].flat()) {
                assert.ok(jobs.has(dependency), `${flow.name}:${job.id} needs missing job ${dependency}`);
            }
        }
    }
});

test("CI keeps browser and accessibility jobs without screenshot comparison", () => {
    const config = YAML.parse(fs.readFileSync(path.join(DIR, "p0-regression.yml"), "utf8")).jobs;
    assert.ok(config.browser && config.a11y);
    assert.ok(!Object.hasOwn(config, "visual"));
    for (const file of workflows.map(item => item.name)) {
        const text = fs.readFileSync(path.join(DIR, file), "utf8");
        assert.doesNotMatch(text, /capture-after\.js|diff-shots\.js|visual-report/, file);
    }
});

test("every setup-node step caches npm", () => {
    const missing = workflows.flatMap(flow => flow.jobs.filter(job =>
        (job.steps || []).some(step => /^actions\/setup-node@/.test(step.uses || "") && step.with?.cache !== "npm")
    ).map(job => `${flow.name}:${job.name}`));
    assert.deepEqual(missing, []);
});

test("Windows runs Node 22 only; the full Node matrix is Linux", () => {
    const odd = workflows.flatMap(flow => flow.jobs.flatMap(job => (matrixRows(job) || []).filter(combo => {
        assert.ok(combo && typeof combo.os === "string" && /^\d+$/.test(String(combo.node)), `${flow.name}:${job.name}: every matrix row needs os and node`);
        return /windows/.test(combo.os) && String(combo.node) !== "22";
    }).map(combo => `${flow.name}:${job.name} ${combo.os}/${combo.node}`)));
    assert.deepEqual(odd, []);
});

test("a pull request starts at most 40 jobs", () => {
    const total = workflows.filter(flow => flow.pullRequest).reduce((sum, flow) => sum + flow.jobs.reduce((count, job) => count + (matrixRows(job)?.length ?? 1), 0), 0);
    assert.ok(total > 0 && total <= 40, `${total} jobs per pull request`);
    console.log(`       ${total} jobs per pull request`);
});

test("compatibility docs agree with the manifest's minimum Node.js version", () => {
    const { engines } = require("../../package.json");
    const docs = fs.readFileSync(path.join(REPO, "docs", "compatibility.md"), "utf8");
    assert.equal(/declares Node\.js `([^`]+)`/.exec(docs)?.[1], engines.node);
});

test("the unused workflow copy is gone", () => {
    assert.equal(fs.existsSync(path.join(REPO, "ci", "github-actions-test.yml")), false);
});

const passed = results.filter(Boolean).length;
console.log(`\n${passed}/${results.length} passed`);
process.exit(passed === results.length ? 0 : 1);
