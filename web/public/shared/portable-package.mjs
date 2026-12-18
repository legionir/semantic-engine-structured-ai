// Portable wire format only. This module has no file access, network, account
// identity, registry, runtime, or permission operations.
export const FORMAT = "agent-os-static-package";
export const MAX_PAYLOAD = 32 * 1024;
export const MAX_BUNDLE = MAX_PAYLOAD + 256;
const kinds = Object.freeze({ application: "text-card", widget: "text-widget" });
const id = /^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*(?![\s\S])/;
const ver = /^(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})(?![\s\S])/;
const sourceId = /^[a-z0-9][a-z0-9-]{0,39}(?![\s\S])/;
const encoder = new TextEncoder();
const fieldsOf = value => value && typeof value === "object" && !Array.isArray(value) ? Object.keys(value) : [];
const fields = (value, required, optional = []) => fieldsOf(value).length > 0 && required.every(key => Object.hasOwn(value, key)) &&
    fieldsOf(value).every(key => required.includes(key) || optional.includes(key));
const text = (value, max) => typeof value === "string" && value.length > 0 && [...value].length <= max;
const empty = value => Array.isArray(value) && value.length === 0;
const kindFor = type => typeof type === "string" && Object.hasOwn(kinds, type) ? kinds[type] : null;
const length = value => encoder.encode(JSON.stringify(value)).byteLength;

export class PackageFormatError extends Error {
    constructor() { super("Choose a supported static package or manifest without source connections, permissions, or executable code."); }
}
const invalid = () => new PackageFormatError();

export function toManifest(payload) {
    if (!fields(payload, ["schemaVersion", "format", "definition"]) || payload.schemaVersion !== 1 || payload.format !== FORMAT || length(payload) > MAX_PAYLOAD) throw invalid();
    const value = payload.definition;
    const kind = kindFor(value?.type);
    if (!kind) throw invalid();
    const widget = value.type === "widget";
    const names = ["id", "name", "version", "type", "body", "maxViewBytes"];
    if (widget) names.push("section", "order");
    if (!fields(value, names) || !text(value.id, 100) || !id.test(value.id) || typeof value.version !== "string" || !ver.test(value.version) ||
        !text(value.name, 120) || !text(value.body, widget ? 2000 : 1200) ||
        (widget && (!text(value.section, 40) || !Number.isSafeInteger(value.order))) ||
        (value.maxViewBytes !== null && (!Number.isInteger(value.maxViewBytes) || value.maxViewBytes < encoder.encode(value.body).byteLength || value.maxViewBytes > 8192))) throw invalid();
    const view = { kind, body: value.body };
    if (widget) Object.assign(view, { section: value.section, order: value.order, sourceId: "portable" });
    const manifest = { schemaVersion: 1, id: value.id, name: value.name, version: value.version, type: value.type,
        scope: { kind: "system" }, sdkVersion: 1, runtime: { kind: "declarative", entry: kind },
        capabilities: [], dependencies: [], lifecycle: { mode: "operator-managed", autoStart: false }, view };
    if (value.maxViewBytes !== null) manifest.resources = { maxViewBytes: value.maxViewBytes };
    return manifest;
}

export function fromManifest(manifest) {
    const required = ["schemaVersion", "id", "name", "version", "type", "scope", "sdkVersion", "runtime", "capabilities", "dependencies", "view"];
    if (!fields(manifest, required, ["resources", "lifecycle"]) || manifest.schemaVersion !== 1 || manifest.sdkVersion !== 1 ||
        !fields(manifest.scope, ["kind"]) || manifest.scope.kind !== "system" || !fields(manifest.runtime, ["kind", "entry"]) ||
        manifest.runtime.kind !== "declarative" || !empty(manifest.capabilities) || !empty(manifest.dependencies)) throw invalid();
    const { id: packageId, name, version, type, resources, lifecycle, view } = manifest;
    const kind = kindFor(type);
    const isWidget = type === "widget";
    if (!kind || manifest.runtime.entry !== kind || !fields(view, isWidget ? ["kind", "body", "section", "sourceId", "order"] : ["kind", "body"]) || view.kind !== kind ||
        (isWidget && (typeof view.sourceId !== "string" || !sourceId.test(view.sourceId))) ||
        (Object.hasOwn(manifest, "resources") && (!fields(resources, ["maxViewBytes"]) || !Number.isInteger(resources.maxViewBytes))) ||
        (Object.hasOwn(manifest, "lifecycle") && (!fields(lifecycle, ["mode", "autoStart"]) || lifecycle.mode !== "operator-managed" || lifecycle.autoStart !== false))) throw invalid();
    const definition = { id: packageId, name, version, type, body: view.body, maxViewBytes: resources?.maxViewBytes ?? null };
    if (isWidget) Object.assign(definition, { section: view.section, order: view.order });
    const payload = { schemaVersion: 1, format: FORMAT, definition };
    toManifest(payload);
    return payload;
}

function fromHomeWidget(widget) {
    if (!fields(widget, ["id", "title", "text"], ["section", "order", "display", "fields", "link"]) ||
        typeof widget.id !== "string" || !sourceId.test(widget.id) || typeof widget.title !== "string" || typeof widget.text !== "string" ||
        (Object.hasOwn(widget, "display") && widget.display !== "block") || (Object.hasOwn(widget, "fields") && !empty(widget.fields)) ||
        (Object.hasOwn(widget, "link") && widget.link !== "" && widget.link !== null) ||
        (Object.hasOwn(widget, "section") && typeof widget.section !== "string") ||
        (Object.hasOwn(widget, "order") && !Number.isSafeInteger(widget.order))) throw invalid();
    const suffix = Array.from(encoder.encode(widget.id), byte => byte.toString(16).padStart(2, "0")).join("");
    return fromManifest({ schemaVersion: 1, id: `imported.widget.${suffix}`, name: widget.title.trim(), version: "1.0.0", type: "widget",
        scope: { kind: "system" }, sdkVersion: 1, runtime: { kind: "declarative", entry: "text-widget" }, capabilities: [], dependencies: [],
        view: { kind: "text-widget", body: widget.text.trim(), section: widget.section?.trim() || "Widgets", sourceId: widget.id, order: widget.order ?? 100 } });
}

export async function digest(payload) {
    if (!globalThis.crypto?.subtle) throw new Error("Package Files needs HTTPS or localhost. Nothing was uploaded.");
    const bytes = await globalThis.crypto.subtle.digest("SHA-256", encoder.encode(JSON.stringify(payload)));
    return Array.from(new Uint8Array(bytes), part => part.toString(16).padStart(2, "0")).join("");
}

// This creates a file-only manifest. It cannot check whether an ID is free
// in any catalog or confer ownership of either identifier.
export function restoreManifestCopy(manifest, newId) {
    const payload = fromManifest(manifest);
    const selectedId = newId === "" ? payload.definition.id : newId;
    const output = toManifest({ ...payload, definition: { ...payload.definition, id: selectedId } });
    return { output, filename: `${output.id}-${output.version}.agent-os-manifest.json` };
}

export async function inspectInput(input) {
    const envelope = input && typeof input === "object" && (Object.hasOwn(input, "sha256") || Object.hasOwn(input, "payload"));
    if (envelope) {
        if (!fields(input, ["sha256", "payload"]) || typeof input.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(input.sha256)) throw invalid();
        const manifest = toManifest(input.payload);
        if (await digest(input.payload) !== input.sha256) throw new Error("The backup checksum does not match. Nothing was restored.");
        return { direction: "restore", definition: input.payload.definition, sha256: input.sha256, output: manifest, filename: `${manifest.id}-${manifest.version}.agent-os-manifest.json` };
    }
    const payload = input && typeof input === "object" && Object.hasOwn(input, "title") ? fromHomeWidget(input) : fromManifest(input);
    const sha256 = await digest(payload);
    return { direction: "export", definition: payload.definition, sha256, output: { sha256, payload },
        filename: `${payload.definition.id}-${payload.definition.version}.agent-os-package.json` };
}
