const MAX_BYTES = 256 * 1024;
const MAX_PATHS = 400;
const MAX_OPERATIONS = 1000;
const methods = Object.freeze(["get", "post", "put", "patch", "delete", "head", "options", "trace"]);
const validPath = /^\/(?!\/)[^\s\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069?#]{0,299}$/u;
const object = value => Boolean(value && typeof value === "object" && !Array.isArray(value));
const invalid = () => Object.assign(new Error("Unsupported OpenAPI JSON"), { code: "OPENAPI_INVALID" });

function label(value, max) {
    if (typeof value !== "string") return "";
    return Array.from(value.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, " ").trim()).slice(0, max).join("");
}

// The file is descriptive data only. Never traverse references or collect
// servers, authentication, payload examples, callbacks or external links.
export function summarizeOpenAPI(bytes) {
    if (!ArrayBuffer.isView(bytes) || bytes.byteLength > MAX_BYTES) throw invalid();
    let spec;
    try { spec = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); }
    catch { throw invalid(); }
    if (!object(spec) || typeof spec.openapi !== "string" || !/^3\.[01]\.\d{1,3}$/.test(spec.openapi) || !object(spec.info) || !object(spec.paths)) throw invalid();
    const title = label(spec.info.title, 120);
    const version = label(spec.info.version, 48);
    if (!title || !version) throw invalid();
    const paths = Object.keys(spec.paths).filter(key => !key.startsWith("x-")).sort();
    if (paths.length > MAX_PATHS) throw invalid();
    const operations = [];
    let referenced = 0;
    for (const route of paths) {
        const item = spec.paths[route];
        if (!validPath.test(route) || !object(item)) throw invalid();
        // A referenced path can inherit other operations. Do not show its
        // siblings as a complete definition or use its reference as a URL.
        if (Object.hasOwn(item, "$ref")) { referenced++; continue; }
        for (const method of methods) {
            if (!Object.hasOwn(item, method)) continue;
            const operation = item[method];
            if (!object(operation)) throw invalid();
            if (Object.hasOwn(operation, "$ref")) { referenced++; continue; }
            if (operations.length >= MAX_OPERATIONS) throw invalid();
            operations.push({ method: method.toUpperCase(), path: route,
                title: label(operation.summary, 160) || label(operation.operationId, 100), deprecated: operation.deprecated === true });
        }
    }
    return { openapi: spec.openapi, title, version, operations, referenced };
}
