"use strict";

// Data-only capture projection. A trusted future cold-source reader supplies
// known captured file bytes; this module never opens a path or claims custody.
const { ContractError } = require("./Contracts");
const { diagnosticKeys, parse } = require("../config/ScopedSettings");
const { CORE_TUNING_KEYS, MAX_PROJECTS, encodeInstallationTunings } = require("./InstallationRestorePlan");
const profileSizeLimit = 1024 * 1024;
const noSource = () => new ContractError("OS_INSTALL_BACKUP_SOURCE_INVALID", "The reviewed installation settings source could not be projected. No archive was written.");
const plain = object => object && Object.getPrototypeOf(object) === Object.prototype;

function decode(file) {
    if (file === null) return {};
    if (!Buffer.isBuffer(file) || !file.length || file.length > profileSizeLimit) throw noSource();
    try {
        const value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(file));
        if (!plain(value)) throw noSource();
        return value;
    } catch { throw noSource(); }
}

function layer(file) {
    const raw = decode(file);
    if ((Object.hasOwn(raw, "version") && raw.version !== "1") || (Object.hasOwn(raw, "settings") && !plain(raw.settings))) throw noSource();
    return raw.settings ?? {};
}

function project({ sourceProjectId, workspaceProfile, centralProfile }) {
    const floor = layer(workspaceProfile), cap = layer(centralProfile);
    const pairs = [];
    for (const key of diagnosticKeys) {
        const file = Object.hasOwn(cap, key) ? cap : floor;
        if (!Object.hasOwn(file, key)) continue;
        const value = parse(key, file[key]);
        if (value === undefined) throw noSource();
        pairs.push([key, value]);
    }
    return { sourceProjectId, settings: Object.fromEntries(pairs) };
}

function projectCapturedInstallation(coreOverrides, selected) {
    if (!Array.isArray(selected) || selected.length > MAX_PROJECTS) throw noSource();
    const raw = decode(coreOverrides);
    const core = Object.fromEntries(CORE_TUNING_KEYS.filter(key => Object.hasOwn(raw, key)).map(key => [key, raw[key]]));
    const projects = selected.map(value => {
        if (!plain(value) || Object.keys(value).length !== 3 ||
            !["sourceProjectId", "workspaceProfile", "centralProfile"].every(key => Object.hasOwn(value, key)) || typeof value.sourceProjectId !== "string") throw noSource();
        return project(value);
    }).sort((a, b) => a.sourceProjectId < b.sourceProjectId ? -1 : a.sourceProjectId > b.sourceProjectId ? 1 : 0);
    // Encoder independently restricts project IDs and allowlisted value types.
    try { return encodeInstallationTunings(core, projects); }
    catch { throw noSource(); }
}

module.exports = { projectCapturedInstallation };
