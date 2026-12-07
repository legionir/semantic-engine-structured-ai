#!/usr/bin/env node
"use strict";

/*
|--------------------------------------------------------------------------
| Architecture checks (plan A1, A2)
|--------------------------------------------------------------------------
|
| A1  - no require cycle among agent/runtime, agent/policy, agent/prompt
|       and agent/mcp (top-level requires: the ones that run at load);
|     - web/server enters agent/ through at most 5 modules (the facade
|       agent/index.js is the one meant to be used);
|     - the count of in-function ("lazy") requires never grows past the
|       recorded budget, so it can only go down.
| A2  - every export of agent/ and web/server is used somewhere else in
|       the repository (code, tests or a JSON registry), or is listed with
|       a reason in ci/architecture-allowlist.json;
|     - identifiers naming legacy state live only in the migration layer.
|
|   node ci/check-architecture.js [--report]
|--------------------------------------------------------------------------
*/

const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const ALLOWLIST = path.join(__dirname, "architecture-allowlist.json");
const CORE = /^agent\/(runtime|policy|prompt|mcp)\//;
const SKIPPED = new Set(["node_modules", "vendor", "public"]);
const REQUIRE = /require\(\s*(["'])([^"']+)\1\s*\)/g;

function maxEntryPoints() { return 5; }


function list(roots, pattern) {

    const out = [];

    const walk = directory => {
        for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
            const full = path.join(directory, entry.name);
            if (entry.isDirectory()) {
                if (!SKIPPED.has(entry.name)) walk(full);
            } else if (pattern.test(entry.name)) {
                out.push(full);
            }
        }
    };

    for (const root of roots) {
        const full = path.join(ROOT, root);
        if (fs.existsSync(full)) walk(full);
    }

    return out;
}


const rel = file => path.relative(ROOT, file).split(path.sep).join("/");


function resolveFrom(from, spec) {

    if (!spec.startsWith(".")) return null;
    const base = path.resolve(path.dirname(from), spec);

    for (const candidate of [base, `${base}.js`, path.join(base, "index.js")]) {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
    }

    return null;
}


/* { top: Map(file -> [file]), lazy: [{ file, target }] }; a line at
   column 0 runs at load, an indented one inside a function */
function requireGraph(files) {

    const top = new Map();
    const lazy = [];

    for (const file of files) {
        const edges = [];
        for (const line of fs.readFileSync(file, "utf8").split("\n")) {
            for (const match of line.matchAll(REQUIRE)) {
                const target = resolveFrom(file, match[2]);
                if (!target) continue;
                if (/^\s/.test(line)) lazy.push({ file: rel(file), target: rel(target) });
                else edges.push(target);
            }
        }
        top.set(file, edges);
    }

    return { top, lazy };
}


function coreCycles(top, isCore = file => CORE.test(rel(file))) {

    const index = new Map();
    const low = new Map();
    const stack = [];
    const onStack = new Set();
    const cycles = [];
    let counter = 0;

    const visit = node => {
        index.set(node, counter);
        low.set(node, counter);
        counter += 1;
        stack.push(node);
        onStack.add(node);

        for (const next of (top.get(node) || []).filter(isCore)) {
            if (!index.has(next)) {
                visit(next);
                low.set(node, Math.min(low.get(node), low.get(next)));
            } else if (onStack.has(next)) {
                low.set(node, Math.min(low.get(node), index.get(next)));
            }
        }

        if (low.get(node) === index.get(node)) {
            const component = [];
            let member;
            do {
                member = stack.pop();
                onStack.delete(member);
                component.push(rel(member));
            } while (member !== node);
            if (component.length > 1 || (top.get(node) || []).includes(node)) cycles.push(component.sort());
        }
    };

    for (const file of top.keys()) {
        if (isCore(file) && !index.has(file)) visit(file);
    }

    return cycles;
}


/*
| The four protected directories as nodes: a cycle here is a load-time
| loop between the modules themselves even when the files differ
| (runtime/A -> prompt/B -> runtime/C), which coreCycles cannot see —
| it only walks core file to core file and drops the crossing edge.
*/
function coreDirCycles(top) {

    const dirOf = file => {
        const match = /agent\/(runtime|policy|prompt|mcp)\//.exec(rel(file));
        return match ? match[1] : null;
    };

    const succ = new Map();

    for (const [file, targets] of top) {

        const from = dirOf(file);
        if (!from) continue;

        for (const target of targets) {

            const to = dirOf(target);
            if (!to || to === from) continue;

            if (!succ.has(from)) succ.set(from, new Set());
            succ.get(from).add(to);
        }
    }

    const pathBetween = (start, end) => {

        const previous = new Map();
        const queue = [start];
        const seen = new Set([start]);

        while (queue.length > 0) {

            const node = queue.shift();
            if (node === end) break;

            for (const next of succ.get(node) || []) {
                if (!seen.has(next)) {
                    seen.add(next);
                    previous.set(next, node);
                    queue.push(next);
                }
            }
        }

        if (!seen.has(end)) return null;

        const chain = [];
        let node = end;
        while (node !== start) {
            chain.push(node);
            node = previous.get(node);
        }
        chain.push(start);
        return chain.reverse();
    };

    const dirs = [...new Set([
        ...succ.keys(),
        ...[...succ.values()].flatMap(set => [...set])
    ])].sort();

    const chains = [];

    for (const a of dirs) {
        for (const b of dirs) {

            if (a >= b) continue;

            const there = pathBetween(a, b);
            const back = there ? pathBetween(b, a) : null;

            if (there && back) {
                chains.push(
                    `require chain between protected directories: ${[...there, ...back.slice(1)].join(" -> ")}`
                );
            }
        }
    }

    return chains;
}


function serverEntryPoints() {

    const entries = new Set();

    for (const file of list(["web/server"], /\.js$/)) {
        const text = fs.readFileSync(file, "utf8");
        for (const match of text.matchAll(REQUIRE)) {
            const target = resolveFrom(file, match[2]);
            if (target && rel(target).startsWith("agent/")) entries.add(rel(target));
        }
        if (/path\.join\([^)]*["']agent["']/.test(text)) entries.add(`${rel(file)} (path.join into agent/)`);
    }

    return [...entries].sort();
}


/* names of `module.exports = { ... }` and `exports.name =` */
function exportNames(text) {

    const names = new Set();
    const block = /^module\.exports\s*=\s*\{([\s\S]*?)\n\};?/m.exec(text);

    if (block) {
        const body = block[1].replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
        let depth = 0;
        let current = "";
        const parts = [];
        for (const char of body) {
            if ("({[".includes(char)) depth += 1;
            if (")}]".includes(char)) depth -= 1;
            if (char === "," && depth === 0) {
                parts.push(current);
                current = "";
            } else {
                current += char;
            }
        }
        parts.push(current);
        for (const part of parts) {
            const name = /^\s*(?:async\s+)?(?:get\s+)?([A-Za-z_$][\w$]*)/.exec(part);
            if (name && !/^\s*\.\.\./.test(part)) names.add(name[1]);
        }
    }

    for (const match of text.matchAll(/^(?:module\.)?exports\.([A-Za-z_$][\w$]*)\s*=/gm)) names.add(match[1]);

    return names;
}


function unusedExports() {

    const modules = list(["agent", "web/server"], /\.js$/);
    const corpus = list(["agent", "web", "bin", "ci", "test", "scripts"], /\.(js|mjs|json)$/)
        .filter(file => !file.endsWith("architecture-allowlist.json"))
        .map(file => [file, fs.readFileSync(file, "utf8")]);
    const unused = [];

    for (const file of modules) {
        const text = fs.readFileSync(file, "utf8");
        for (const name of exportNames(text)) {
            const pattern = new RegExp(`\\b${name.replace(/\$/g, "\\$")}\\b`);
            const used = corpus.some(([other, body]) => other !== file && pattern.test(body));
            if (!used) unused.push(`${rel(file)}:${name}`);
        }
    }

    return unused;
}


/* `legacy` as part of an identifier, outside comments and strings */
function legacyIdentifiers(migration) {

    const found = [];

    for (const file of list(["agent", "web/server", "bin"], /\.js$/)) {
        if (rel(file) in migration) continue;
        const code = fs.readFileSync(file, "utf8")
            .replace(/\/\*[\s\S]*?\*\//g, "")
            .replace(/\/\/.*$/gm, "")
            .replace(/`(?:\\.|[^`\\])*`|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/g, "\"\"");
        for (const match of code.matchAll(/\b[\w$]*legacy[\w$]*\b/gi)) found.push(`${rel(file)}:${match[0]}`);
    }

    return [...new Set(found)];
}


function allowlist() {

    return JSON.parse(fs.readFileSync(ALLOWLIST, "utf8"));
}


function check() {

    const allowed = allowlist();
    const { top, lazy } = requireGraph(list(["agent", "web/server"], /\.js$/));
    const entries = serverEntryPoints();
    const unused = unusedExports();
    const listed = new Set(Object.keys(allowed.unused_exports));
    const problems = [];

    for (const cycle of coreCycles(top)) problems.push(`require cycle: ${cycle.join(" -> ")}`);
    for (const chain of coreDirCycles(top)) problems.push(chain);
    if (entries.length > maxEntryPoints()) problems.push(`web/server enters agent/ through ${entries.length} modules (at most ${maxEntryPoints()}): ${entries.join(", ")}`);
    if (lazy.length > allowed.lazy_require_budget) problems.push(`${lazy.length} in-function requires (budget ${allowed.lazy_require_budget}); require at the top or lower nothing`);
    for (const item of unused.filter(name => !listed.has(name))) problems.push(`unused export ${item}: remove it, or list it with a reason`);
    for (const item of [...listed].filter(name => !unused.includes(name))) problems.push(`stale allowlist entry ${item}: it is used now`);
    for (const item of legacyIdentifiers(allowed.migration_layer)) problems.push(`legacy identifier outside the migration layer: ${item}`);

    return { problems, lazy: lazy.length, entries, unused, budget: allowed.lazy_require_budget };
}


if (require.main === module) {

    const result = check();

    for (const line of result.problems) console.error(line);
    console.log(`architecture: in-function requires ${result.lazy}/${result.budget}, web/server entry points ${result.entries.length}/${maxEntryPoints()}, unused exports ${result.unused.length} (all allowlisted: ${result.problems.every(line => !line.startsWith("unused"))}), problems ${result.problems.length}`);
    if (process.argv.includes("--report")) console.log(result.unused.join("\n"));
    process.exit(result.problems.length ? 1 : 0);
}


module.exports = { check, coreCycles, coreDirCycles, requireGraph, exportNames, unusedExports, serverEntryPoints, legacyIdentifiers, maxEntryPoints };
