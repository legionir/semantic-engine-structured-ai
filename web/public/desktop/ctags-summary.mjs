const MAX_BYTES = 256 * 1024;
const MAX_LINES = 4096;
const MAX_SYMBOLS = 2000;
const MAX_RECORD = 8192;
const unsafe = /[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/u;
const invalid = () => Object.assign(new Error("Unsupported Ctags JSON Lines index"), { code: "CTAGS_INVALID" });

function label(value, max) {
    return typeof value === "string" && value.length <= max && value.trim() && !unsafe.test(value) ? value : "";
}

function relativeFile(value) {
    const name = label(value, 384);
    const path = name === name.trim() ? name.replace(/^\.\//, "") : "";
    if (!path || /[\\:]/u.test(path) || path.split("/").some(part => !part || part === "." || part === "..")) return null;
    return path;
}

// Project selected by the caller's existing Storage client. Tag paths and
// patterns are never opened, linked, or executed. Only a few fields survive.
export function summarizeCtags(bytes) {
    if (!ArrayBuffer.isView(bytes) || bytes.byteLength > MAX_BYTES) throw invalid();
    let lines;
    try { lines = new TextDecoder("utf-8", { fatal: true }).decode(bytes).split(/\r?\n/u); }
    catch { throw invalid(); }
    if (lines.at(-1) === "") lines.pop();
    if (lines.length > MAX_LINES) throw invalid();
    const symbols = [];
    let version, ignored = 0, tags = 0;
    for (const line of lines) {
        if (line.length > MAX_RECORD) throw invalid();
        if (!line.trim()) continue;
        let row;
        try { row = JSON.parse(line); }
        catch { throw invalid(); }
        if (!row || Array.isArray(row) || typeof row !== "object") throw invalid();
        if (row._type === "ptag") {
            if (row.name === "JSON_OUTPUT_VERSION") {
                if (version !== undefined || row.path !== "1.0") throw invalid();
                version = row.path;
            }
            continue;
        }
        if (row._type !== "tag" || ++tags > MAX_SYMBOLS) throw invalid();
        const name = label(row.name, 160);
        const path = relativeFile(row.path);
        const lineNumber = Object.hasOwn(row, "line") ? row.line : undefined;
        if (!name || !path || (lineNumber !== undefined && (!Number.isSafeInteger(lineNumber) || lineNumber < 1 || lineNumber > 10_000_000))) {
            ignored++;
            continue;
        }
        symbols.push({ name, path, line: lineNumber ?? null, kind: label(row.kind, 60), scope: label(row.scope, 100) });
    }
    return { symbols, ignored };
}
