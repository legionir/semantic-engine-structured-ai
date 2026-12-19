"use strict";

const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const { ROUTES } = require("../../web/server/RouteInventory");
const definitions = require("../../agent/config/settings-definitions/11");

const root = path.resolve(__dirname, "../..");
const read = name => readFileSync(path.join(root, name), "utf8");
const guidePath = "docs/agent-os/usage-and-troubleshooting.md";
const apiPath = "docs/agent-os/api.md";
const guide = read(guidePath);
const api = read(apiPath);

function routeKeys(routes) {
    return routes.map(parts => parts.join(" ")).sort();
}

test("every new Agent OS route is indexed and has a documented contract", () => {
    const projectSurface = new Set(["desktop-summary", "agents", "jobs", "memory-summary", "configuration-summary"]);
    const shipped = ROUTES.map(({ method, path: route }) => [method, route]).filter(([method, route]) => route.startsWith("/api/agent-os/v1/") || route.startsWith("/api/projects/:projectId/manifest-validation") || (
        method === "GET" && route.startsWith("/api/projects/:projectId/") && projectSurface.has(route.split("/").at(-1))
    ));
    const index = [...guide.matchAll(/`(GET|PUT|POST|DELETE|PATCH) (\/api\/[^`]+)`/g)].map(match => match.slice(1));
    assert.deepEqual(routeKeys(index), routeKeys(shipped));
    for (const [method, route] of shipped) {
        const slug = route.split("/").at(-1);
        if (route.endsWith("/owner-desktop")) {
            assert.ok(api.includes("`GET /api/agent-os/v1/owner-desktop`"));
            assert.ok(api.includes("`PUT` compares"));
        } else if (route.startsWith("/api/agent-os/v1/appearance/")) {
            assert.ok(api.includes(`| \`${method} ${route.split("/api/agent-os/v1/")[1]}\` |`), route);
        } else if (route.startsWith("/api/projects/:projectId/manifest-validation")) {
            assert.ok(api.includes(`| \`${method} ${route.split("/api/projects/:projectId/")[1]}\` |`), route);
        } else if (route.startsWith("/api/projects/")) {
            assert.ok(api.includes(`| \`${slug}\` |`), route);
        } else {
            assert.ok(api.includes(`| \`${method} ${slug}\` |`), route);
        }
    }
});

test("operator entry points and deployment-only flags appear in the guide", () => {
    const catalog = read("bin/agent-os-catalog.js");
    const usage = catalog.match(/^const usage = "Usage: ([^"\n]+)";/m)?.[1];
    assert.ok(usage, "could not find catalog command usage");
    for (const section of usage.split(";")) {
        const group = section.match(/(?:DIRECTORY|PARENT) ([a-z-]+(?:\|[a-z-]+)*)/)?.[1];
        assert.ok(group, `unrecognized catalog usage: ${section}`);
        for (const command of group.split("|")) assert.ok(guide.includes(`\`${command}\``), `undocumented operator command: ${command}`);
    }
    const ownerUsage = read("bin/agent-os-owner-backup.js").match(/^const usage = "Usage: ([^"\n]+)";/m)?.[1];
    assert.ok(ownerUsage);
    assert.ok(guide.includes("`agent-os-owner-backup.js`"));
    for (const section of ownerUsage.split(" | ")) {
        const operation = section.trim().split(" ").find(word => ["export", "verify", "restore"].includes(word));
        assert.ok(operation && guide.includes(`\`${operation}\``), section);
    }
    const stateUsage = read("bin/agent-os-owner-backup.js").match(/^const stateUsage = "Encrypted preview state: ([^"\n]+)";/m)?.[1];
    assert.ok(stateUsage);
    const stateGuide = read("docs/agent-os/owner-preview-state-backup.md");
    for (const section of stateUsage.split(" | ")) {
        const operation = section.split(" ")[0];
        assert.ok(guide.includes(`\`${operation}\``) && stateGuide.includes(`agent-os-owner-backup.js ${operation} `), section);
    }
    for (const { key } of definitions) assert.ok(guide.includes(key), `undocumented deployment flag: ${key}`);
});

test("feature rows include a use case, access boundary and failure guidance", () => {
    const rows = guide.split("\n").filter(line => /^\| [A-Z]/.test(line) && !line.startsWith("| Feature |"));
    assert.ok(rows.length >= 18, "review required guide rows");
    for (const row of rows) {
        const cells = row.split("|").slice(1, -1).map(cell => cell.trim());
        assert.equal(cells.length, 4, row);
        assert.ok(cells[0].length > 0, row);
        for (const cell of cells.slice(1)) assert.ok(cell.length > 10, row);
    }
});

test("guide is linked from both entry points and all its Markdown links resolve locally", () => {
    assert.ok(read("README.md").includes(`(${guidePath})`));
    assert.ok(read("docs/agent-os/README.md").includes(`(${path.basename(guidePath)})`));
    for (const [, destination] of guide.matchAll(/\[[^\]\n]+\]\(([^)\n]+)\)/g)) {
        const [name, anchor] = destination.split("#");
        const contents = name ? read(path.join(path.dirname(guidePath), name)) : guide;
        if (!anchor) continue;
        const headings = [...contents.matchAll(/^#{1,6} (.+)$/gm)].map(match => match[1]
            .toLowerCase().replace(/[^\p{L}\p{N}_ -]/gu, "").replaceAll(" ", "-"));
        assert.ok(headings.includes(anchor), `missing heading: ${destination}`);
    }
});


test("the static authoring walkthrough is linked and tracks the real operator entry points", () => {
    const name = "first-static-package.md";
    for (const parent of ["README.md", "release-checklist.md", "usage-and-troubleshooting.md"]) {
        assert.ok(read(`docs/agent-os/${parent}`).includes(`](${name})`), parent);
    }
    const how = read(`docs/agent-os/${name}`);
    for (const action of ["validate", "queue-validation", "approve-review", "work-once", "report", "trace", "register", "registry"]) {
        assert.ok(how.includes(`bin/agent-os-catalog.js "$catalog" ${action} `) ||
            new RegExp(`bin/agent-os-catalog\\.js "\\$catalog" ${action}$`, "m").test(how), action);
    }
    assert.match(how, /--hold-for-review true/);
    assert.match(how, /Ctrl\+C/);
});
