"use strict";

/*
|--------------------------------------------------------------------------
| CI cost stays bounded (plan T4)
|--------------------------------------------------------------------------
|
| Every job has a timeout, every Node setup caches npm, Windows runs Node
| 22 only, the old unused workflow copy is gone, and a pull request starts
| at most 40 jobs. The workflows are read line by line (no YAML library
| in the dependencies); matrices must use the explicit `include:` form so
| the count is exact.
|--------------------------------------------------------------------------
*/

const assert = require("assert");
const fs = require("fs");
const path = require("path");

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

/* { name, jobs: [{ name, lines }], pullRequest } */
function parse(file) {
    const lines = fs.readFileSync(file, "utf8").split(/\r?\n/);
    const start = lines.indexOf("jobs:");
    const jobs = [];
    for (let i = start + 1; i < lines.length; i++) {
        const header = /^ {2}([\w-]+):\s*$/.exec(lines[i]);
        if (header) jobs.push({ name: header[1], lines: [] });
        else if (jobs.length) jobs[jobs.length - 1].lines.push(lines[i]);
    }
    const triggers = lines.slice(0, start).join("\n");
    return { name: path.basename(file), jobs, pullRequest: /^\s{2}pull_request:/m.test(triggers) };
}

/* how many jobs one job definition starts */
function width(job) {
    const text = job.lines.join("\n");
    if (!/^\s+matrix:/m.test(text)) return 1;
    assert.ok(/^\s+include:/m.test(text), `${job.name}: use an explicit matrix include list`);
    return (text.match(/^\s+- os:/gm) || []).length;
}

function combos(job) {
    const found = [];
    job.lines.forEach((line, index) => {
        const os = /^\s+- os:\s*(\S+)/.exec(line);
        const node = os && /^\s+node:\s*(\S+)/.exec(job.lines[index + 1] || "");
        if (os) found.push({ os: os[1], node: node && node[1] });
    });
    return found;
}

const workflows = fs.readdirSync(DIR).filter(name => name.endsWith(".yml")).map(name => parse(path.join(DIR, name)));

test("every job of every workflow has timeout-minutes", () => {
    const missing = workflows.flatMap(flow => flow.jobs.filter(job => !job.lines.some(line => /^\s{4}timeout-minutes:\s*\d+/.test(line))).map(job => `${flow.name}:${job.name}`));
    assert.deepEqual(missing, []);
});

test("every setup-node step caches npm", () => {
    const missing = [];
    for (const flow of workflows) {
        for (const job of flow.jobs) {
            job.lines.forEach((line, index) => {
                if (/uses:\s*actions\/setup-node/.test(line) && !job.lines.slice(index + 1, index + 6).some(next => /cache:\s*npm/.test(next))) {
                    missing.push(`${flow.name}:${job.name}`);
                }
            });
        }
    }
    assert.deepEqual(missing, []);
});

test("Windows runs Node 22 only; the full Node matrix is Linux", () => {
    const odd = workflows.flatMap(flow => flow.jobs.flatMap(job => combos(job).filter(combo => /windows/.test(combo.os) && combo.node !== "22").map(combo => `${flow.name}:${job.name} ${combo.os}/${combo.node}`)));
    assert.deepEqual(odd, []);
});

test("a pull request starts at most 40 jobs", () => {
    const total = workflows.filter(flow => flow.pullRequest).reduce((sum, flow) => sum + flow.jobs.reduce((count, job) => count + width(job), 0), 0);
    assert.ok(total <= 40, `${total} jobs per pull request`);
    console.log(`       ${total} jobs per pull request`);
});

test("the unused workflow copy is gone", () => {
    assert.equal(fs.existsSync(path.join(REPO, "ci", "github-actions-test.yml")), false);
});

const passed = results.filter(Boolean).length;
console.log(`\n${passed}/${results.length} passed`);
process.exit(passed === results.length ? 0 : 1);
