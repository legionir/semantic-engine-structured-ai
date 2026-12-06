"use strict";

/*
| UI-2.6: the empty Changes view's "create repository" action runs through
| SnapshotGitInit.initRepository: a plain workspace gets a repository, a
| workspace already inside one is refused, a missing folder is refused.
*/

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { initRepository } = require("../../agent/runtime/SnapshotGitInit");

const results = [];


async function test(name, fn) {

    try {

        await fn();
        results.push({ name, ok: true });
        console.log(`  ok   ${name}`);

    } catch (error) {
        results.push({ name, ok: false, error });
        console.log(`  FAIL ${name}`);
        console.log(`       ${error.message}`);
    }
}


async function main() {

    await test("a workspace without git gets a repository", async () => {

        const root = fs.mkdtempSync(path.join(os.tmpdir(), "git-init-"));

        const result = await initRepository(root);

        assert.equal(result.initialized, true);
        assert.equal(result.root, root);
        assert.ok(fs.existsSync(path.join(root, ".git")), "the repository exists");

        fs.rmSync(root, { recursive: true, force: true });
    });

    await test("a workspace already inside a repository is refused", async () => {

        const root = fs.mkdtempSync(path.join(os.tmpdir(), "git-init-"));

        await initRepository(root);

        await assert.rejects(
            () => initRepository(root),
            error => error.code === "ALREADY_A_REPOSITORY"
        );

        fs.rmSync(root, { recursive: true, force: true });
    });

    await test("a workspace nested under an existing repository is refused", async () => {

        const parent = fs.mkdtempSync(path.join(os.tmpdir(), "git-init-"));
        const nested = path.join(parent, "workspace");

        fs.mkdirSync(nested);
        await initRepository(parent);

        await assert.rejects(
            () => initRepository(nested),
            error => error.code === "ALREADY_A_REPOSITORY"
        );

        fs.rmSync(parent, { recursive: true, force: true });
    });

    await test("a missing folder is not a repository", async () => {

        await assert.rejects(
            () => initRepository(path.join(os.tmpdir(), "git-init-missing-xyz")),
            error => error.code === "NOT_A_REPOSITORY"
        );
    });

    console.log(`\n${results.filter(r => r.ok).length}/${results.length} passed`);
    process.exit(results.every(r => r.ok) ? 0 : 1);
}


main();
