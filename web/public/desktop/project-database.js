import { element, projectFilePanel, projectReportList } from "./project-file-panel.js";
import { summarizeSQLiteTables } from "./sqlite-tables-summary.mjs";

const paths = Object.freeze(["sqlite-tables.json", "reports/sqlite-tables.json"]);
const kinds = Object.freeze({ table: "Table", view: "View" });

function listColumns(target, info) {
    if (!info?.entries.length) return;
    const detail = element(target, "details");
    detail.className = "os-project-operation-details os-project-db-columns";
    element(detail, "summary", "Declared columns");
    const rows = element(detail, "ul");
    for (const column of info.entries) {
        const item = element(rows, "li");
        element(item, "code", column.name);
        const flags = [column.primaryKey ? `Primary key ${column.primaryKey}` : "", column.notNull ? "Declared NOT NULL" : "", column.generated ? "Generated" : ""].filter(Boolean);
        if (flags.length) item.append(` · ${flags.join(" · ")}`);
    }
    if (info.truncated) element(detail, "p", "Showing the first 30 column names in this saved inventory.");
}

export function projectDatabase(parent, projectId) {
    return projectFilePanel(parent, projectId, {
        paths, className: "os-project-database", title: "Database tables", noun: "The database report", limitKiB: 128,
        terminalWorkflow: "database",
        instructions: "Read a saved SQLite table inventory. This is not a database connection and does not run SQL or show table data.",
        label: "Inventory file", button: "Show tables", empty: "No database inventory opened.",
        invalid: { SQLITE_TABLES_INVALID: "is not a supported, bounded SQLite table inventory." },
        render(content, selected, bytes) {
            const { tables, omitted } = summarizeSQLiteTables(bytes);
            if (omitted) element(content, "p", `${omitted} internal, unsupported or non-main ${omitted === 1 ? "record was" : "records were"} omitted.`);
            if (!tables.length) element(content, "p", "No supported main-schema tables or views in this saved inventory.");
            else projectReportList(content, tables, {
                label: "Filter table and view names", placeholder: "Example: records", ariaLabel: "Saved SQLite tables and views",
                noun: "objects", countLabel: "tables and views", empty: "No matching tables or views in this saved inventory.",
                match: ({ name, type }) => `${name} ${type}`,
                render(li, { name, type, columns, withoutRowid, strict, columnInfo }) {
                    element(li, "code", name).className = "os-project-api-operation";
                    element(li, "span", `${kinds[type]} · ${columns} ${columns === 1 ? "column" : "columns"}`);
                    if (withoutRowid || strict) element(li, "span", [strict ? "STRICT" : "", withoutRowid ? "WITHOUT ROWID" : ""].filter(Boolean).join(" · "));
                    listColumns(li, columnInfo);
                }
            });
            return `${selected} · Saved SQLite inventory`;
        }
    });
}
