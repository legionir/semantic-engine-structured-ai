"use strict";

const fs = require("node:fs");
const { recordAttempt, recordProof } = require("../../../agent/os/ValidationDeliveryJournal");
const [root, phase, operation, rawTarget, rawInput, at] = process.argv.slice(2);
const rename = fs.renameSync;
fs.renameSync = (source, target) => {
    if (phase === "before") process.exit(21);
    rename(source, target);
    if (phase === "after") process.exit(22);
};
const record = { attempt: recordAttempt, proof: recordProof }[operation];
record(root, JSON.parse(rawTarget), JSON.parse(rawInput), Number(at));
