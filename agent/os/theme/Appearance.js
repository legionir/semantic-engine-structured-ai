"use strict";

const { randomBytes } = require("node:crypto");
const Store = require("./Store");
const { invalid } = require("./Schema");
const { compile } = require("./Compiler");

const pending = new Map();
const maxPending = 32;
const ticketPattern = /^[a-f0-9]{48}$/;
const previewTtl = 5 * 60 * 1000;
const catalogPath = "/api/agent-os/v1/appearance";
const scopePath = project => project === null ? `${catalogPath}/desktop` : `${catalogPath}/project/${project}`;
const keys = (value, fields) => value && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).length === fields.length && fields.every(field => Object.hasOwn(value, field));

function options(root, state, project, pointer, selectable = false) {
    const { entry, theme } = Store.readRevision(root, state, pointer.bundle, selectable);
    const artifact = compile(theme, pointer.overrides, { scope: scopePath(project), bundle: entry.digest });
    if (pointer.effective !== undefined && pointer.effective !== artifact.id) throw Store.unavailable();
    const base = `${scopePath(project)}/files/${entry.digest}/${artifact.id}`;
    const assets = artifact.assets.map(asset => ({ id: asset.id, mime: asset.mediaType,
        href: `${base}/${asset.id}.${asset.mediaType === "image/png" ? "png" : "woff2"}`,
        integrity: `sha256-${Buffer.from(asset.sha256, "hex").toString("base64")}` }));
    return { entry, artifact, view: { id: artifact.id, mountId: artifact.mountId, bundle: entry.digest, name: entry.name, version: entry.version,
        overrides: artifact.overrides, css: `${base}/theme.css`, integrity: artifact.integrity, assets } };
}

function availableOptions(root, state, project, pointer) {
    if (!pointer || pointer === "builtin") return null;
    try { return options(root, state, project, pointer); }
    catch (error) {
        if (["OS_THEME_UNAVAILABLE", "OS_THEME_INVALID", "ENOENT", "ENOTDIR", "EACCES"].includes(error.code)) return null;
        throw error;
    }
}

function snapshot(root, project) {
    const state = Store.read(root);
    const row = Store.preference(state, project);
    const current = availableOptions(root, state, project, row.current)?.view || null;
    const catalog = state.catalog.filter(entry => entry.status === "eligible")
        .map(({ id, version, name, digest, reviewId, themeContract, status }) => ({ id, version, name, digest, reviewId, themeContract, status }));
    return {
        schemaVersion: 1, revision: state.revision, catalog,
        current,
        builtIn: row.current === "builtin" || project === null,
        reason: row.current && row.current !== "builtin" && !current
            ? "The saved theme is no longer available. Using the fallback appearance." : null,
        canRollback: ["builtin", "inherit"].includes(row.previous) || Boolean(availableOptions(root, state, project, row.previous))
    };
}

function prune() {
    for (const [id, row] of pending) if (row.until <= Date.now()) pending.delete(id);
}

function preview(root, owner, project, input) {
    if (!keys(input, ["revision", "action", "bundle", "overrides"]) || !Number.isSafeInteger(input.revision) ||
        !["activate", "rollback"].includes(input.action)) throw invalid("Invalid appearance preview request.");
    const state = Store.read(root);
    if (input.revision !== state.revision) throw Store.conflict();
    let current;
    if (input.action === "rollback") {
        if (input.bundle !== null || input.overrides !== null) throw invalid("Rollback uses the previous exact selection.");
        current = Store.preference(state, project).previous;
        if (!current) throw Store.unavailable();
    } else {
        if (!Store.hex(input.bundle) || input.overrides === null) throw invalid("Choose an exact bundle and valid overrides.");
        current = { bundle: input.bundle, overrides: input.overrides };
    }
    const selected = typeof current === "string" ? null : options(root, state, project, current, input.action === "activate");
    const ticket = randomBytes(24).toString("hex");
    prune();
    if (pending.size >= maxPending) pending.delete(pending.keys().next().value);
    const pointer = selected ? { bundle: selected.entry.digest, effective: selected.artifact.id, overrides: selected.artifact.overrides } : current;
    pending.set(ticket, { owner, root, project, pointer, action: input.action, revision: state.revision, until: Date.now() + previewTtl });
    return { schemaVersion: 1, ticket, revision: state.revision, preview: selected?.view || null, fallback: typeof current === "string" ? current : null };
}

function change(root, owner, project, input) {
    if (!keys(input, ["revision", "action", "ticket"]) || !Number.isSafeInteger(input.revision) || input.revision < 0 ||
        !["commit", "inherit", "builtin", "reset"].includes(input.action)) throw invalid("Invalid appearance change request.");
    if (input.action !== "commit") {
        if (input.ticket !== null || (input.action === "reset" && project !== null) || (input.action === "inherit" && project === null)) throw invalid("Invalid appearance reset scope.");
        Store.save(root, project, input.revision, () => ({ current: input.action === "builtin" ? "builtin" : null, action: input.action }));
        return snapshot(root, project);
    }
    prune();
    if (typeof input.ticket !== "string" || !ticketPattern.test(input.ticket)) throw invalid("Invalid appearance preview ticket.");
    const row = pending.get(input.ticket);
    if (!row || row.owner !== owner || row.root !== root || row.project !== project || row.revision !== input.revision) throw Store.conflict();
    Store.save(root, project, input.revision, state => {
        if (typeof row.pointer !== "string") options(root, state, project, row.pointer, row.action === "activate");
        return { current: row.pointer === "inherit" ? null : row.pointer, action: row.action };
    });
    pending.delete(input.ticket);
    return snapshot(root, project);
}

function file(root, owner, project, bundle, effective, name) {
    const state = Store.read(root);
    prune();
    const hit = pointer => pointer && pointer.bundle === bundle && pointer.effective === effective;
    const current = Store.preference(state, project).current;
    const preview = [...pending.values()].find(row => row.owner === owner && row.root === root && row.project === project &&
        row.revision === state.revision && hit(row.pointer));
    const selected = hit(current) ? options(root, state, project, current) : preview && options(root, state, project, preview.pointer, preview.action === "activate");
    if (!selected) throw Store.unavailable();
    if (name === "theme.css") return { bytes: selected.artifact.css, mime: "text/css; charset=utf-8" };
    const exact = selected.view.assets.find(asset => asset.href.endsWith(`/${name}`));
    if (!exact) throw Store.unavailable();
    return { bytes: selected.artifact.assets.find(asset => asset.id === exact.id).bytes, mime: exact.mime };
}

module.exports = { catalogPath, Store, snapshot, preview, change, file };
