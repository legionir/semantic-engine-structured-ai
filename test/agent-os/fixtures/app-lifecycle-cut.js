"use strict";

const fs = require("node:fs");
const { recordIntent, recordObservation } = require("../../../agent/os/AppLifecycleJournal");
const [root, phase, operation, rawBinding, rawInput] = process.argv.slice(2);
const rename = fs.renameSync;
fs.renameSync = (source, target) => {
    if (phase === "before") process.exit(21);
    rename(source, target);
    if (phase === "after") process.exit(22);
};
const record = { intent: recordIntent, observation: recordObservation }[operation];
record(root, JSON.parse(rawBinding), JSON.parse(rawInput));
