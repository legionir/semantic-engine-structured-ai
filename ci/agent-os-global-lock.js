"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { createRequire } = require("node:module");

const plainPackage = /^[a-z0-9][a-z0-9_-]*$/;
const plainVersion = /^[0-9]+\.[0-9]+\.[0-9]+$/;
const read = file => JSON.parse(fs.readFileSync(file, "utf8"));

function runtimeLock(lock) {
    assert.equal(lock.lockfileVersion, 3, "This fixture expects a v3 npm lockfile.");
    const rows = Object.entries(lock.packages).filter(([location, value]) => location && !value.dev);
    assert(rows.length > 0 && rows.length <= 100, "Expected a bounded runtime dependency list.");
    return new Map(rows.map(([location, entry]) => {
        const name = location.slice("node_modules/".length);
        assert(location === `node_modules/${name}` && plainPackage.test(name) && plainVersion.test(entry.version),
            "Only the current flat, unscoped lock layout is supported by this fixture.");
        const filename = `${name}-${entry.version}.tgz`;
        assert.equal(entry.resolved, `https://registry.npmjs.org/${name}/-/${filename}`);
        assert.match(entry.integrity, /^sha512-[A-Za-z0-9+/]{86}==$/);
        return [name, { ...entry, filename }];
    }));
}

function verifyTarball(file, integrity, filename) {
    const stat = fs.lstatSync(file);
    assert(stat.isFile() && stat.size > 0 && stat.size <= 32 * 1024 ** 2, "Expected a bounded regular cached tarball.");
    const bytes = fs.readFileSync(file);
    const actual = createHash("sha512").update(bytes).digest("base64");
    assert.equal(`sha512-${actual}`, integrity, `Lockfile integrity mismatch for ${filename}`);
    return bytes;
}

function seedTarballs(locked, cache, directory) {
    for (const { filename, integrity } of locked.values()) {
        // npm 10 cacache content address. No credentials, HTTP cache index or
        // cache writes are needed when the lockfile supplies the exact digest.
        const hex = Buffer.from(integrity.slice(7), "base64").toString("hex");
        const file = path.join(cache, "_cacache", "content-v2", "sha512", hex.slice(0, 2), hex.slice(2, 4), hex.slice(4));
        assert(fs.existsSync(file), `The cached tarball for ${filename} is missing; no dependency was fetched.`);
        const bytes = verifyTarball(file, integrity, filename);
        fs.writeFileSync(path.join(directory, filename), bytes, { mode: 0o600, flag: "wx" });
    }
}

function verifyInstalled(lock, locked, modules) {
    const name = lock.packages[""].name;
    assert.equal(name, "structured-ai");
    assert.deepEqual(fs.readdirSync(modules).sort(), [name, ...locked.keys()].sort());
    for (const [id, expected] of [[name, lock.packages[""]], ...locked]) {
        const directory = path.join(modules, id);
        assert(fs.lstatSync(directory).isDirectory(), `Expected installed files, not a link: ${id}`);
        const metadata = path.join(directory, "package.json");
        const installed = read(metadata);
        assert.equal(installed.name, id);
        assert.equal(installed.version, expected.version);
        assert(!fs.existsSync(path.join(directory, "node_modules")), "The fixture does not allow additional nested dependencies.");
        for (const child of Object.keys({ ...installed.dependencies, ...installed.optionalDependencies })) {
            assert(locked.has(child), `Unpinned dependency ${child}`);
            const paths = createRequire(metadata).resolve.paths(child);
            const firstFound = paths.find(search => fs.existsSync(path.join(search, child, "package.json")));
            assert.equal(firstFound, modules, `Dependency ${child} must resolve inside the disposable prefix.`);
        }
    }
    console.log(JSON.stringify({ package: `${name}@${lock.packages[""].version}`, lockedRuntimeDependencies: Object.fromEntries(Array.from(locked, ([id, row]) => [id, row.version])) }));
}

if (require.main === module) {
    const [mode, lockFile, directory, destination] = process.argv.slice(2);
    const lock = read(lockFile);
    const locked = runtimeLock(lock);
    if (mode === "seed") seedTarballs(locked, directory, destination);
    else if (mode === "installed") verifyInstalled(lock, locked, directory);
    else throw new Error("Choose seed or installed.");
}
