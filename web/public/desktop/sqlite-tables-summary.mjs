const MAX_BYTES = 128 * 1024;
const MAX_ROWS = 1000;
const kinds = new Set(["table", "view", "shadow", "virtual"]);
const nameAllowed = value => typeof value === "string" && value.length <= 160 && Boolean(value.trim()) &&
    !/[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/u.test(value);
const isBit = value => value === 0 || value === 1;
const invalid = () => Object.assign(new Error("Unsupported SQLite table inventory"), { code: "SQLITE_TABLES_INVALID" });

// This parses only JSON data saved previously. It cannot open a database,
// run SQL, follow references, or use any additional field in a row.
export function summarizeSQLiteTables(bytes) {
    if (!ArrayBuffer.isView(bytes) || bytes.byteLength > MAX_BYTES) throw invalid();
    let rows;
    try { rows = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); }
    catch { throw invalid(); }
    if (!Array.isArray(rows) || rows.length > MAX_ROWS) throw invalid();
    const tables = [];
    let omitted = 0;
    const used = new Set();
    for (const row of rows) {
        if (!row || Array.isArray(row) || typeof row !== "object" || !nameAllowed(row.schema) || !kinds.has(row.type) ||
            !Number.isSafeInteger(row.ncol) || row.ncol < 0 || row.ncol > 32_767 || !isBit(row.wr) || !isBit(row.strict)) throw invalid();
        if (!nameAllowed(row.name) || row.schema !== "main" || /^sqlite_/i.test(row.name) || !["table", "view"].includes(row.type)) {
            omitted++;
            continue;
        }
        // SQLite identifiers fold ASCII case in a schema, not Unicode case.
        const key = row.name.replace(/[A-Z]/g, letter => letter.toLowerCase());
        if (used.has(key)) throw invalid();
        used.add(key);
        tables.push({ name: row.name, type: row.type, columns: row.ncol, withoutRowid: row.wr === 1, strict: row.strict === 1 });
    }
    return { tables, omitted };
}
