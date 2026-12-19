"use strict";

// Used only by the disposable restored-Core acceptance fixture. Descriptors
// 3/4/5 are its private stage parent, fresh target parent, and staged tree.
const { spawnSync } = require("node:child_process");
const [helper, cut] = process.argv.slice(2);
if (cut === "before") process.exit(31);
if (cut !== "after") process.exit(1);
const result = spawnSync(helper, [], { env: {}, stdio: ["ignore", "pipe", "pipe", 3, 4, 5], timeout: 8000 });
if (result.error || result.signal) process.exit(1);
// Simulate a vanished supervisor acknowledgement. The parent never treats
// this exit as success or retries; it reads the previously reviewed target.
process.exit(32);
