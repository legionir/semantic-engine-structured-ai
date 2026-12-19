"use strict";

const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { loadPackage } = require("./Package");
const { compile, verifyCompiled } = require("./Compiler");
const { invalid } = require("./Schema");
const AtomicFile = require("../../persistence/AtomicFile");

const publicDir = path.resolve(__dirname, "../../../web/public");
const standard = ["styles/tokens.css", "styles/fonts.css", "styles/base.css", "desktop/desktop.css", "desktop/appearance.css"];
const csp = "default-src 'none'; style-src 'self'; img-src 'self'; font-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const sampleCss = `
body { padding: 16px; }
.theme-nav { display: flex; gap: 16px; flex-wrap: wrap; margin-block: 12px; }
.theme-gallery { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 440px), 1fr)); gap: 16px; }
.theme-sample { min-width: 0; position: relative; }
.theme-sample .os-main { grid-template-columns: minmax(0, 1fr); min-height: 0; padding: 8px; }
.theme-sample .os-blank { margin: 20px; }
.theme-sample .os-windows { min-height: 240px; }
.theme-sample .os-top { grid-template-columns: auto minmax(0, 1fr); padding-inline: 12px; }
.theme-sample .os-header-actions { grid-column: 1 / -1; }
.theme-sample .os-apps { grid-template-columns: repeat(auto-fit, minmax(100px, 1fr)); }
.theme-sample label { margin-block-start: 12px; }
.theme-sample [role=status] { color: var(--s-text-muted); }
.theme-sample .sample-error { color: var(--s-bad-strong); }
`;
function gallery(label, id, prefix) {
    // Labels are fixed shell copy, not supplied by the package.
    return `<section class="theme-sample"${id ? ` data-os-look="${id}"` : ""} aria-labelledby="${prefix}-heading">
  <div class="os-wallpaper" aria-hidden="true"></div>
  <h2 id="${prefix}-heading" class="theme-sample-heading">${label}</h2>
  <header class="os-top"><strong>Agent OS</strong>
    <div class="os-header-search"><svg aria-hidden="true" viewBox="0 0 24 24"><circle cx="10.5" cy="10.5" r="5.5"/><path d="m15 15 4 4"/></svg>
      <input aria-label="${label} sample search" placeholder="Search launcher" type="search"></div>
    <div class="os-header-actions"><span class="os-preview">Offline preview</span><button class="os-chrome-action" type="button">Theme</button></div></header>
  <div class="os-main">
    <section class="os-launcher" aria-label="${label} sample launcher">
      <h3>Launcher</h3><div class="os-apps" role="group" aria-label="Apps">
        <button class="os-launch-entry" type="button" aria-current="true"><svg class="os-launch-icon" aria-hidden="true" viewBox="0 0 24 24"><path d="M3 6a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>Open project</button><button disabled>Install update</button></div>
      <p role="status">Loading recent activity…</p><p class="sample-error">Could not load the sample report.</p>
    </section>
    <section class="os-workspace" aria-label="${label} sample workspace"><div class="os-windows">
      <div class="os-blank"><span class="os-kicker">WORKSPACE 01</span><h2>Your desktop</h2><p>No projects are open.</p></div>
    </div></section>
  </div></section>`;
}

function render(artifact, mode) {
    return `<!doctype html><html lang="en" data-theme="${mode}"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp.replace("; frame-ancestors 'none'", "")}">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>Desktop theme preview</title>
${standard.map(file => `<link rel="stylesheet" href="${file}">`).join("\n")}
<link rel="stylesheet" href="sample.css"><link rel="stylesheet" href="theme/theme.css"></head>
<body class="os-desktop"><main><h1>Desktop theme preview</h1><p>Synthetic data only. No sign-in. Nothing is activated here.</p>
<nav class="theme-nav" aria-label="Mode"><a href="light.html"${mode === "light" ? ' aria-current="page"' : ""}>Light</a><a href="dark.html"${mode === "dark" ? ' aria-current="page"' : ""}>Dark</a></nav>
<div class="theme-gallery">${gallery("Built-in", null, "built-in")}${gallery("Candidate", artifact.id, "candidate")}</div></main></body></html>`;
}

function build(directory) {
    const theme = loadPackage(directory);
    const artifact = compile(theme);
    const compiled = path.resolve(directory, "compiled");
    if (!fs.existsSync(compiled)) fs.mkdirSync(compiled, { mode: 0o700 });
    if (fs.realpathSync(compiled) !== compiled || !fs.lstatSync(compiled).isDirectory()) throw invalid("compiled must be a regular local directory.");
    AtomicFile.writeFile(path.join(compiled, "theme.css"), artifact.css);
    return { ...verifyCompiled(loadPackage(directory)), id: artifact.id };
}

function inspected(directory) {
    const theme = loadPackage(directory);
    return { theme, artifact: verifyCompiled(theme) };
}

function check(directory) {
    return describe(inspected(directory));
}

function describe({ theme, artifact }) {
    const { id, name, version, author, license } = theme.manifest;
    return { id, name, version, author, license, bundleDigest: artifact.digest, effectiveDigest: artifact.id, assets: theme.manifest.assets };
}

function previewFiles(directory) {
    return renderPreviewFiles(inspected(directory).artifact);
}

function renderPreviewFiles(artifact) {
    const files = new Map();
    for (const mode of ["light", "dark"]) files.set(`${mode}.html`, Buffer.from(render(artifact, mode)));
    for (const file of standard) files.set(file, fs.readFileSync(path.join(publicDir, file)));
    const fontCss = files.get("styles/fonts.css").toString();
    for (const match of fontCss.matchAll(/url\(["']?(?:\.\.\/|\/)([a-z0-9/_.-]+\.woff2)["']?\)/gi)) files.set(match[1], fs.readFileSync(path.join(publicDir, match[1])));
    files.set("sample.css", Buffer.from(sampleCss));
    files.set("theme/theme.css", artifact.css);
    for (const entry of artifact.assets) {
        if (entry.mediaType === "image/png") files.set(`desktop/${entry.id}.png`, entry.bytes);
        else files.set(`theme/${entry.id}.woff2`, entry.bytes);
    }
    return files;
}

function writeTree(output, files, { durable = false } = {}) {
    fs.mkdirSync(output, { mode: 0o700 });
    const parents = new Set([output]);
    for (const [name, bytes] of files) {
        const file = path.join(output, name);
        fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
        parents.add(path.dirname(file));
        if (durable) AtomicFile.writeFile(file, bytes, { mode: 0o600, syncDir: true });
        else fs.writeFileSync(file, bytes, { flag: "wx", mode: 0o600 });
    }
    if (durable && process.platform !== "win32") for (const dir of parents) {
        const fd = fs.openSync(dir, "r");
        try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    }
}

function servePreview(directory) {
    return servePreviewFiles(previewFiles(directory));
}

function servePreviewFiles(files) {
    const types = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".png": "image/png", ".woff2": "font/woff2" };
    const server = http.createServer((req, res) => {
        const file = req.url === "/" ? "dark.html" : req.url.slice(1);
        if (req.headers.host !== `127.0.0.1:${server.address().port}` || req.method !== "GET") { res.writeHead(404).end(); return; }
        if (file === "favicon.ico") { res.writeHead(204).end(); return; }
        if (!files.has(file)) { res.writeHead(404).end(); return; }
        res.writeHead(200, { "content-type": types[path.extname(file)], "content-security-policy": csp,
            "cache-control": "no-store", "x-content-type-options": "nosniff" }).end(files.get(file));
    });
    return server.listen(0, "127.0.0.1");
}

module.exports = { build, check, inspected, describe, previewFiles, renderPreviewFiles, writeTree, servePreview, servePreviewFiles };
