"use strict";

// A fresh process reads the fixture's signed assignment. It receives public
// verification inputs only, not a creator assertion or a signing key.
const fs = require("node:fs");
const path = require("node:path");
const { createPublicKey } = require("node:crypto");
const target = fs.realpathSync(process.argv[2]);
if (process.argv[3] === "--hold-test-lock") {
    const { acquire } = require(path.join(target, "agent/persistence/RunLock"));
    const { directory } = JSON.parse(fs.readFileSync(0, "utf8"));
    acquire(directory, { owner: "fixture-abrupt-assignment-checkpoint" });
    process.stdout.write("locked\n");
    setInterval(() => {}, 1000);
} else {
    run();
}

function pauseCheckpointRename(mode, directory) {
    if (!['--pause-before-rename', '--pause-after-rename'].includes(mode)) throw new TypeError('Unknown fixture phase.');
    const expected = path.join(directory, 'installed-assignment-checkpoint.json');
    const rename = fs.renameSync;
    const pause = () => {
        fs.writeSync(1, 'checkpoint rename paused\n');
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10_000);
        throw new Error('Parent did not stop the paused fixture.');
    };
    fs.renameSync = (from, to) => {
        if (to !== expected || !from.startsWith(`${expected}.tmp-${process.pid}-`)) return rename(from, to);
        if (mode === '--pause-before-rename') pause();
        rename(from, to);
        pause();
    };
}

function run() {
    const { creatorAssignmentSnapshot } = require(path.join(target, "agent/os/CreatorAssignmentSnapshot"));
    const { assignment, catalogDirectory, creatorPublicKey, realm, catalogStamp, now } = JSON.parse(fs.readFileSync(0, "utf8"));
    if (process.argv[3]) pauseCheckpointRename(process.argv[3], assignment.checkpointDirectory);
    const read = creatorAssignmentSnapshot({ ...assignment, now: () => now, publicKey: createPublicKey(assignment.publicKey) }, {
        catalogDirectory, creatorKey: createPublicKey(creatorPublicKey), realm, catalogStamp,
        // This probe checks the persisted floor, not owner authorization. The
        // integrated tests validate real fixture bindings separately.
        checkBindings: rows => {
            if (!Array.isArray(rows) || rows.length > 2) throw new TypeError("Unexpected fixture rows.");
            return rows;
        }
    });
    try {
        const { bindings } = read();
        process.stdout.write(JSON.stringify({ available: true, count: bindings.length }));
    } catch (error) {
        if (error.code !== "OS_CREATOR_ASSIGNMENT_UNAVAILABLE") throw error;
        process.stdout.write(JSON.stringify({ available: false }));
    }
}
