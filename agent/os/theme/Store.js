"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { resolveDataHome } = require("../../projects/ProjectStore");
const AtomicFile = require("../../persistence/AtomicFile");
const RunLock = require("../../persistence/RunLock");
const { readFile, json, loadPackage } = require("./Package");
const { writeTree } = require("./Maker");
const { verifyCompiled } = require("./Compiler");
const { checkOverrides, invalid } = require("./Schema");
const { reviewedFile, validReviewId, hex } = require("./ImportReview");

const projectId = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const rowLimit = 64;
const blank = () => ({ schemaVersion: 1, revision: 0, catalog: [], selections: [], audit: [] });
const localRoot = () => path.join(fs.realpathSync(resolveDataHome()), "agent-os-appearance");
const error = (code, message) => Object.assign(new Error(message), { code });
const unavailable = () => error("OS_THEME_UNAVAILABLE", "The appearance or its private store is unavailable.");
const conflict = () => error("OS_THEME_CONFLICT", "Appearance changed. Reload and preview your choice again.");
const isProject = value => typeof value === "string" && projectId.test(value);

function directory(root, create = false) {
    if (create) fs.mkdirSync(root, { mode: 0o700, recursive: true });
    try {
        const stat = fs.lstatSync(root);
        if (!stat.isDirectory() || fs.realpathSync(root) !== root || (process.platform !== "win32" && (stat.mode & 0o077))) throw unavailable();
        return true;
    } catch (err) { if (!create && err.code === "ENOENT") return false; throw err; }
}

function read(root = localRoot()) {
    if (!directory(root)) return blank();
    const filename = path.join(root, "appearance.json");
    let state;
    try {
        if (process.platform !== "win32" && (fs.lstatSync(filename).mode & 0o077)) throw unavailable();
        state = json(readFile(filename, 256 * 1024), "appearance state");
    } catch (err) { if (err.code === "ENOENT") return blank(); throw err; }
    if (state?.schemaVersion !== 1 || !Number.isSafeInteger(state.revision) || state.revision < 0 ||
        ![state.catalog, state.selections, state.audit].every(rows => Array.isArray(rows) && rows.length <= rowLimit)) throw unavailable();
    for (const entry of state.catalog) {
        if (!hex(entry?.digest) || !["eligible", "delisted", "withdrawn"].includes(entry.status) ||
            !validReviewId(entry.reviewId) || typeof entry.id !== "string" || typeof entry.version !== "string" ||
            typeof entry.name !== "string" || entry.themeContract !== 1) throw unavailable();
        if (Object.hasOwn(entry, "importReview")) {
            const review = entry.importReview;
            if (review?.kind !== "desktop-theme-import-review" || review.schemaVersion !== 1 || !hex(review.fileDigest) ||
                review.bundleDigest !== entry.digest || review.reviewId !== entry.reviewId || review.themeId !== entry.id ||
                review.themeVersion !== entry.version || review.name !== entry.name || review.themeContract !== entry.themeContract ||
                review.compilerVersion !== 1 || typeof review.author !== "string" || typeof review.license !== "string") throw unavailable();
        }
    }
    for (const row of state.selections) {
        if (row?.project !== null && !isProject(row?.project)) throw unavailable();
        for (const item of [row.current, row.previous]) if (item !== null && item !== "builtin" && item !== "inherit") {
            if (!hex(item?.bundle) || !hex(item?.effective)) throw unavailable();
            checkOverrides(item.overrides);
        }
    }
    if (new Set(state.catalog.map(entry => entry.digest)).size !== state.catalog.length ||
        new Set(state.selections.map(row => row.project)).size !== state.selections.length) throw unavailable();
    return state;
}

function transaction(root, change) {
    directory(root, true);
    const release = RunLock.acquire(root, { owner: "agent-os-appearance" });
    try {
        const state = read(root);
        const event = change(state);
        if (!event) return state;
        if (state.selections.length > rowLimit || state.catalog.length > rowLimit || state.revision >= Number.MAX_SAFE_INTEGER - 1) throw unavailable();
        state.revision++;
        state.audit = [...state.audit, { ...event, revision: state.revision, at: Date.now() }].slice(-rowLimit);
        const bytes = `${JSON.stringify(state)}\n`;
        if (Buffer.byteLength(bytes) > 256 * 1024) throw unavailable();
        AtomicFile.writeFile(path.join(root, "appearance.json"), bytes, { mode: 0o600, fsync: true, syncDir: true });
        return state;
    } finally { release(); }
}

function readRevision(root, state, bundle, selectable = false) {
    const entry = state.catalog.find(row => row.digest === bundle);
    if (!entry || entry.status === "withdrawn" || (selectable && entry.status !== "eligible")) throw unavailable();
    const dir = path.join(root, "revisions", bundle);
    if (!directory(dir)) throw unavailable();
    const theme = loadPackage(dir, { sanitizeFonts: false });
    if (verifyCompiled(theme).digest !== entry.digest || theme.manifest.id !== entry.id || theme.manifest.version !== entry.version) throw unavailable();
    return { entry, theme };
}

function admit(source, expected, review, root = localRoot()) {
    if (!hex(expected) || !validReviewId(review)) throw invalid("Supply the exact reviewed bundle digest and a local review ID.");
    const theme = loadPackage(source);
    if (verifyCompiled(theme).digest !== expected) throw invalid("The package differs from the reviewed bundle digest.");
    return publish(theme, expected, review, root);
}

function admitFile(file, expectedFile, receipt, root) {
    const { theme, artifact, review } = reviewedFile(file, expectedFile, receipt);
    return publish(theme, artifact.digest, review.reviewId, root ?? localRoot(), review);
}

function publish(theme, expected, review, root, importReview) {
    const { id, version, name } = theme.manifest;
    let published;
    transaction(root, state => {
        if (state.catalog.some(row => row.digest === expected)) throw conflict();
        if (state.catalog.length >= rowLimit || state.revision >= Number.MAX_SAFE_INTEGER - 1) throw unavailable();
        const parent = path.join(root, "revisions");
        directory(parent, true);
        const final = path.join(parent, expected);
        if (directory(final)) {
            // Recover an orphan published before the catalog transaction committed.
            if (verifyCompiled(loadPackage(final)).digest !== expected) throw unavailable();
        } else {
            const stage = path.join(parent, `.stage-${randomUUID()}`);
            try {
                writeTree(stage, theme.files, { durable: true });
                if (verifyCompiled(loadPackage(stage, { sanitizeFonts: false })).digest !== expected) throw unavailable();
                fs.renameSync(stage, final);
                syncDirectory(parent);
            } finally { fs.rmSync(stage, { recursive: true, force: true }); }
        }
        published = { id, version, name, digest: expected, reviewId: review, themeContract: 1, status: "eligible" };
        if (importReview) published.importReview = importReview;
        state.catalog.push(published);
        return { action: "admit", bundle: expected, reviewId: review, ...(importReview ? { fileDigest: importReview.fileDigest } : {}) };
    });
    return published;
}

function syncDirectory(root) {
    if (process.platform === "win32") return;
    const fd = fs.openSync(root, "r");
    try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

function disposition(bundle, status, root = localRoot()) {
    if (!hex(bundle) || !["delisted", "withdrawn"].includes(status)) throw invalid("Supply the exact revision digest to delist or withdraw.");
    return transaction(root, state => {
        const entry = state.catalog.find(row => row.digest === bundle);
        if (!entry || entry.status === "withdrawn" || entry.status === status) throw unavailable();
        entry.status = status;
        return { action: status, bundle };
    }).catalog.find(row => row.digest === bundle);
}

function preference(state, project) {
    return state.selections.find(row => row.project === project) || { project, current: null, previous: null };
}

function save(root, project, expected, resolve) {
    return transaction(root, state => {
        if (state.revision !== expected) throw conflict();
        if (project !== null && !isProject(project)) throw invalid("Invalid project appearance scope.");
        const old = preference(state, project);
        const { current, action } = resolve(state, old);
        if (action === "reset") {
            // Reset all project panes without touching the layout or losing the prior exact selection.
            state.selections = state.selections.map(row => row.current && row.current !== "builtin"
                ? { project: row.project, current: null, previous: row.current } : row);
        } else {
            const previous = JSON.stringify(current) === JSON.stringify(old.current) ? old.previous : (old.current || (project === null ? "builtin" : "inherit"));
            state.selections = [...state.selections.filter(row => row.project !== project), { project, current, previous }];
        }
        return { action, project, ...(hex(current?.bundle) ? { bundle: current.bundle, effective: current.effective } : {}) };
    });
}

module.exports = { localRoot, read, readRevision, admit, admitFile, disposition, preference, save, hex, isProject, unavailable, conflict };
