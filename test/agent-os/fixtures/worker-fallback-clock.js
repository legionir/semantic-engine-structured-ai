"use strict";

const fs = require("node:fs");
const path = require("node:path");
const clock = path.join(process.argv[2], "test-clock");
Date.now = () => Number(fs.readFileSync(clock, "utf8"));
fs.watch = () => {
    throw Object.assign(new Error("File watcher disabled in fixture"), { code: "ENOSYS" });
};
