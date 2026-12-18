const MAX_BYTES = 128 * 1024;
const MAX_ROWS = 1000;
const MAX_COLUMN_ROWS = 1024;
const DISPLAY_COLUMNS = 30;
const kinds = new Set(["table", "view", "shadow", "virtual"]);
const nameAllowed = value => typeof value === "string" && value.length <= 160 && Boolean(value.trim()) &&
    !/[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/u.test(value);
const isBit = value => value === 0 || value === 1;
const invalid = () => Object.assign(new Error("Unsupported SQLite table inventory"), { code: "SQLITE_TABLES_INVALID" });

const object = value => Boolean(value && typeof value === "object" && !Array.isArray(value));
const foldedName = name => name.replace(/[A-Z]/g, letter => letter.toLowerCase());

function columnDetails(raw, declaredCount) {
    if (!Array.isArray(raw) || raw.length !== declaredCount || raw.length > MAX_COLUMN_ROWS) throw invalid();
    const names = new Set(), ids = new Set(), primary = new Set();
    const result = [];
    for (const column of raw) {
        if (!object(column) || !nameAllowed(column.name) || !Number.isSafeInteger(column.cid) || column.cid < 0 ||
            column.cid >= declaredCount || !isBit(column.notnull) || !Number.isSafeInteger(column.pk) || column.pk < 0 ||
            column.pk > declaredCount || ![0, 2, 3].includes(column.hidden)) throw invalid();
        const key = foldedName(column.name);
        if (names.has(key) || ids.has(column.cid) || (column.pk && primary.has(column.pk))) throw invalid();
        names.add(key); ids.add(column.cid);
        if (column.pk) primary.add(column.pk);
        result.push({ position: column.cid, name: column.name, notNull: column.notnull === 1, primaryKey: column.pk,
            generated: column.hidden === 2 || column.hidden === 3 });
    }
    for (let ordinal = 1; ordinal <= primary.size; ordinal++) if (!primary.has(ordinal)) throw invalid();
    result.sort((a, b) => a.position - b.position);
    return { entries: result.slice(0, DISPLAY_COLUMNS), truncated: result.length > DISPLAY_COLUMNS };
}

// This parses only JSON data saved previously. It cannot open a database,
// run SQL, follow references, or read values or default expressions.
export function summarizeSQLiteTables(bytes) {
    if (!ArrayBuffer.isView(bytes) || bytes.byteLength > MAX_BYTES) throw invalid();
    let rows;
    try { rows = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); }
    catch { throw invalid(); }
    const extended = object(rows) && rows.format === "agent-os-sqlite-inventory" && rows.schemaVersion === 1;
    if (extended) rows = rows.tables;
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
        const key = foldedName(row.name);
        if (used.has(key)) throw invalid();
        used.add(key);
        const columns = extended && Object.hasOwn(row, "columns") ? { columnInfo: columnDetails(row.columns, row.ncol) } : {};
        tables.push({ name: row.name, type: row.type, columns: row.ncol, withoutRowid: row.wr === 1, strict: row.strict === 1, ...columns });
    }
    return { tables, omitted };
}
