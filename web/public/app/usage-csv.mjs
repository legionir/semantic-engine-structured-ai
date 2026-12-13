/* CSV has no cell types. Prefix text a spreadsheet may read as a formula;
   quote embedded CSV delimiters separately. Numeric columns stay numeric. */
function quote(text) {
    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function textCell(value) {
    const text = value == null ? "" : String(value);
    const formulaLike = /^[\s\p{Cf}]*[=+@\-＝＋＠－]/u.test(text) || /^[\t\r\n]/.test(text);
    return quote(formulaLike ? `'${text}` : text);
}

function numberCell(value) {
    return Number.isFinite(value) ? String(value) : "";
}

export function usageCsv(records) {
    const head = ["time", "project", "run_id", "turn_id", "agent", "role", "model", "input_tokens", "output_tokens", "cached_tokens", "estimated", "duration_ms", "input_by_section"];
    const sections = record => record.sections && typeof record.sections === "object"
        ? Object.entries(record.sections).map(([name, tokens]) => `${name}:${Number.isFinite(tokens) ? Math.round(tokens) : ""}`).join(";")
        : "";

    return [head.join(","), ...records.map(record => [
        ...[new Date(record.at).toISOString(), record.project_id, record.run_id, record.turn_id, record.agent, record.role, record.model].map(textCell),
        ...[record.prompt_tokens, record.completion_tokens, record.cached_tokens].map(numberCell),
        textCell(record.estimated ? "yes" : "no"), numberCell(record.duration_ms), textCell(sections(record))
    ].join(","))].join("\n") + "\n";
}
