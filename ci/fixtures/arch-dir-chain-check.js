/* Acceptance for the extended architecture check: the two indirect chains
   between the protected directories are rejected while they exist at load
   time and accepted once the crossing requires are lazy (indented). */
"use strict";

const arch = require("../check-architecture.js");
const fs = require("fs");
const os = require("os");
const path = require("path");

let failures = 0;

const check = (label, condition, detail) => {
    console.log(`${condition ? "ok  " : "FAIL"} ${label}${condition ? "" : ` — ${detail}`}`);
    if (!condition) failures += 1;
};

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "arch-chain-"));

const mk = (relative, body) => {
    const file = path.join(dir, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, body);
};

const collect = () => {
    const files = [];
    const walk = entry => {
        for (const entry2 of fs.readdirSync(entry, { withFileTypes: true })) {
            const file = path.join(entry, entry2.name);
            if (entry2.isDirectory()) walk(file);
            else if (entry2.name.endsWith(".js")) files.push(file);
        }
    };
    walk(path.join(dir, "agent"));
    return arch.coreDirCycles(arch.requireGraph(files).top);
};

try {

    /* runtime/A -> prompt/B -> runtime/C: the TaskMentions shape */
    mk("agent/runtime/a.js", "const b = require(\"../prompt/b\");\n");
    mk("agent/prompt/b.js", "const c = require(\"../runtime/c\");\n");
    mk("agent/runtime/c.js", "module.exports = {};\n");

    /* runtime/D -> prompt/E -> runtime/F -> prompt/G -> runtime/D: the
       ProjectInstructionsBuilder -> LogStore shape */
    mk("agent/runtime/d.js", "const e = require(\"../prompt/e\");\n");
    mk("agent/prompt/e.js", "const f = require(\"../runtime/f\");\n");
    mk("agent/runtime/f.js", "const g = require(\"../prompt/g\");\n");
    mk("agent/prompt/g.js", "const d = require(\"../runtime/d\");\n");

    const before = collect();
    check("both chains exist before the fix (one directory cycle reported)", before.length === 1, JSON.stringify(before));
    check("the reported cycle names both directories", before.every(line => line.includes("prompt -> runtime -> prompt")), before.join("; "));

    /* every runtime -> prompt load-time hop goes lazy (indented) */
    mk("agent/runtime/a.js", "function load() {\n    return require(\"../prompt/b\");\n}\nmodule.exports = { load };\n");
    mk("agent/runtime/d.js", "function load() {\n    return require(\"../prompt/e\");\n}\nmodule.exports = { load };\n");
    mk("agent/runtime/f.js", "function load() {\n    return require(\"../prompt/g\");\n}\nmodule.exports = { load };\n");

    const after = collect();
    check("lazy crossing requires remove the cycle", after.length === 0, JSON.stringify(after));

    /* one-way prompt -> runtime (the LogStore direction) is not a cycle */
    fs.rmSync(path.join(dir, "agent"), { recursive: true, force: true });
    mk("agent/prompt/h.js", "const i = require(\"../runtime/i\");\n");
    mk("agent/runtime/i.js", "module.exports = {};\n");
    const oneWay = collect();
    check("a single direction between the directories is allowed", oneWay.length === 0, JSON.stringify(oneWay));

    /* the real repository passes the extended check too */
    const real = arch.check();
    check("the repository has no chain after the fix", real.problems.length === 0, JSON.stringify(real.problems));

    /* and the file-level core cycle check still runs unchanged */
    check("coreCycles still rejects a direct core-to-core loop",
        arch.coreCycles(new Map([
            ["agent/runtime/x.js", ["agent/prompt/y.js"]],
            ["agent/prompt/y.js", ["agent/runtime/x.js"]]
        ])).length === 1, "coreCycles missed a direct loop");

} finally {
    fs.rmSync(dir, { recursive: true, force: true });
}

console.log(failures === 0 ? "all assertions passed" : `${failures} assertion(s) failed`);
process.exit(failures === 0 ? 0 : 1);
